import { describe, expect, it } from "vitest";
import type { KaijuDb } from "@kaiju/db";
import type { MetricsReader, NodeCondition } from "../session-usage/metrics.js";
import {
  deploymentsCheck,
  modelProvidersCheck,
  nodesCheck,
  postgresCheck,
  runSystemChecks,
  SYSTEM_CHECKS,
  worstStatus,
  type SystemCheckContext,
  type SystemCheckDef,
} from "./checks.js";
import type { DeploymentReplicas, DeploymentReader } from "./deployments.js";

// KOBE-852 (AO-3): the minimal system health checks behind the Site console's summary.

const db = (execute: () => Promise<unknown>) => ({ execute }) as unknown as KaijuDb;
const okDb = db(async () => ({ rows: [] }));
const ctx = (over: Partial<SystemCheckContext> = {}): SystemCheckContext => ({
  db: okDb,
  now: new Date("2026-11-28T12:00:00Z"),
  ...over,
});

const node = (name: string, over: Partial<NodeCondition> = {}): NodeCondition => ({
  name,
  ready: true,
  diskPressure: false,
  memoryPressure: false,
  pidPressure: false,
  unschedulable: false,
  ...over,
});
const metrics = (nodes: NodeCondition[] | "forbidden"): MetricsReader => ({
  pods: async () => ({ available: true, pods: [] }),
  nodes: async () => ({ available: true, nodes: [] }),
  nodeStatus: async () =>
    nodes === "forbidden" ? { available: false, reason: "forbidden" } : { available: true, nodes },
});
const deployments = (list: DeploymentReplicas[]): DeploymentReader => ({
  list: async () => ({ available: true, deployments: list }),
});

describe("worstStatus", () => {
  it("is the worst finding; unknown ranks above green and below yellow", () => {
    expect(worstStatus([{ status: "green" }, { status: "red" }, { status: "yellow" }])).toBe("red");
    expect(worstStatus([{ status: "green" }, { status: "unknown" }])).toBe("unknown");
    expect(worstStatus([{ status: "unknown" }, { status: "yellow" }])).toBe("yellow");
    expect(worstStatus([{ status: "green" }])).toBe("green");
    expect(worstStatus([])).toBe("unknown");
  });
});

describe("nodes", () => {
  it("is green when every node is ready", async () => {
    expect(await nodesCheck.run(ctx({ metrics: metrics([node("a"), node("b")]) }))).toEqual({
      status: "green",
      label: "2 of 2 nodes ready",
    });
  });

  it("is red for a node not ready or low on disk", async () => {
    const r = await nodesCheck.run(
      ctx({
        metrics: metrics([
          node("a", { ready: false }),
          node("b", { diskPressure: true }),
          node("c"),
        ]),
      }),
    );
    expect(r).toEqual({ status: "red", label: "2 of 3 nodes ready, 1 low on disk" });
  });

  it("is yellow under memory pressure or cordoned", async () => {
    expect(
      (await nodesCheck.run(ctx({ metrics: metrics([node("a", { memoryPressure: true })]) })))
        .status,
    ).toBe("yellow");
    expect(
      await nodesCheck.run(ctx({ metrics: metrics([node("a", { unschedulable: true })]) })),
    ).toEqual({ status: "yellow", label: "1 of 1 node ready, 1 cordoned" });
  });

  it("is unknown without the Node list", async () => {
    expect((await nodesCheck.run(ctx({ metrics: metrics("forbidden") }))).status).toBe("unknown");
    expect((await nodesCheck.run(ctx())).status).toBe("unknown");
  });
});

describe("Kaiju services", () => {
  it("is green at desired replicas, yellow below, red with none available", async () => {
    const d = (component: string, desired: number, available: number) => ({
      component,
      desired,
      available,
    });
    expect(
      await deploymentsCheck.run(ctx({ deployments: deployments([d("server", 2, 2)]) })),
    ).toEqual({ status: "green", label: "All 1 service at desired replicas" });
    expect(
      await deploymentsCheck.run(
        ctx({ deployments: deployments([d("server", 2, 1), d("web", 1, 1)]) }),
      ),
    ).toEqual({ status: "yellow", label: "server below desired replicas" });
    expect(
      await deploymentsCheck.run(
        ctx({ deployments: deployments([d("server", 2, 1), d("mcp-proxy", 1, 0)]) }),
      ),
    ).toEqual({ status: "red", label: "mcp-proxy not running" });
    expect((await deploymentsCheck.run(ctx())).status).toBe("unknown");
  });
});

describe("Postgres", () => {
  it("is red when the round trip fails", async () => {
    const down = db(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(await postgresCheck.run(ctx({ db: down }))).toEqual({
      status: "red",
      label: "Not reachable",
    });
    expect((await postgresCheck.run(ctx())).status).toBe("green");
  });
});

describe("model providers", () => {
  const gateway = (row: object | undefined) => db(async () => ({ rows: row ? [row] : [] }));

  it("is red when the gateway cannot apply provider settings", async () => {
    const r = await modelProvidersCheck.run(
      ctx({ db: gateway({ desired: 3, synced: 2, error: "bifrost_unreachable" }) }),
    );
    expect(r.status).toBe("red");
  });

  // Review L3: no guessing "in sync".
  it("is unknown without the gateway record, yellow when settings wait unapplied", async () => {
    expect(await modelProvidersCheck.run(ctx({ db: gateway(undefined) }))).toEqual({
      status: "unknown",
      label: "Model gateway state not recorded",
    });
    const at = (minutesAgo: number) =>
      new Date(Date.parse("2026-11-28T12:00:00Z") - minutesAgo * 60_000).toISOString();
    const behind = (attempt: string | null) =>
      modelProvidersCheck.run(
        ctx({
          db: gateway({ desired: 3, synced: 2, error: null, attempt }),
          providerCalls: async () => ({ calls: 0, errors: 0 }),
        }),
      );
    expect((await behind(at(30))).status).toBe("yellow");
    expect((await behind(null)).status).toBe("yellow");
    // A change made a minute ago is still being applied.
    expect((await behind(at(1))).status).toBe("green");
  });

  it("grades the last hour's provider error share", async () => {
    const run = (calls: number, errors: number) =>
      modelProvidersCheck.run(
        ctx({
          db: gateway({ desired: 2, synced: 2, error: null, attempt: null }),
          providerCalls: async () => ({ calls, errors }),
        }),
      );
    expect(await run(100, 0)).toEqual({ status: "green", label: "Answering" });
    expect((await run(100, 15)).status).toBe("yellow");
    expect(await run(10, 6)).toEqual({
      status: "red",
      label: "6 of 10 calls failed in the last hour",
    });
    // Too few calls to judge.
    expect((await run(3, 3)).status).toBe("green");
  });
});

describe("runSystemChecks", () => {
  it("runs the minimal set in order, each failure or timeout its own unknown answer", async () => {
    expect(SYSTEM_CHECKS.map((c) => c.id)).toEqual([
      "nodes",
      "deployments",
      "postgres",
      "team_reconcile",
      "model_providers",
    ]);
    const throws: SystemCheckDef = {
      id: "throws",
      title: "Throws",
      run: async () => {
        throw new Error("boom");
      },
    };
    const hangs: SystemCheckDef = {
      id: "hangs",
      title: "Hangs",
      run: () => new Promise(() => undefined),
    };
    const failed: string[] = [];
    const out = await runSystemChecks(
      ctx(),
      [throws, hangs, postgresCheck],
      (id) => failed.push(id),
      50,
    );
    expect(out).toEqual([
      { id: "throws", title: "Throws", status: "unknown", label: "Couldn't check" },
      { id: "hangs", title: "Hangs", status: "unknown", label: "Couldn't check" },
      { id: "postgres", title: "Postgres", status: "green", label: "Reachable" },
    ]);
    expect(failed.sort()).toEqual(["hangs", "throws"]);
  });
});
