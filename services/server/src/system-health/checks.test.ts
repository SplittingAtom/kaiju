import { describe, expect, it } from "vitest";
import type { KaijuDb } from "@kaiju/db";
import type { MetricsReader, NodeCondition } from "../session-usage/metrics.js";
import {
  backgroundJobsCheck,
  CHECK_CARDS,
  CHECK_STATUSES,
  cardStatuses,
  compareStatus,
  countsTowardStatus,
  STATUS_RANK,
  deploymentsCheck,
  FAST_INTERVAL_MS,
  SLOW_INTERVAL_MS,
  jobStatus,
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
import type { JobRunRow } from "./job-runs.js";
import { DEFAULT_THRESHOLDS, parseThresholds } from "./thresholds.js";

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

  // KOBE-948: a check for a feature that is not set up is listed but never counted.
  it("leaves not_configured checks out of the status", () => {
    expect(worstStatus([{ status: "green" }, { status: "not_configured" }])).toBe("green");
    expect(worstStatus([{ status: "not_configured" }, { status: "yellow" }])).toBe("yellow");
    expect(worstStatus([{ status: "not_configured" }, { status: "unknown" }])).toBe("unknown");
    // Nothing counted: as with no checks at all, Kaiju cannot say.
    expect(worstStatus([{ status: "not_configured" }])).toBe("unknown");
    expect(countsTowardStatus("not_configured")).toBe(false);
    expect(countsTowardStatus("unknown")).toBe(true);
  });
});

describe("status rank (KOBE-948)", () => {
  it("orders every status, not_configured lowest, red highest", () => {
    expect(CHECK_STATUSES).toEqual(["not_configured", "green", "unknown", "yellow", "red"]);
    expect(Object.keys(STATUS_RANK).sort()).toEqual([...CHECK_STATUSES].sort());
    const ranks = CHECK_STATUSES.map((s) => STATUS_RANK[s]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(ranks).size).toBe(ranks.length);
  });

  it("sorts worst first with compareStatus", () => {
    const sorted = (["green", "not_configured", "red", "unknown", "yellow"] as const)
      .slice()
      .sort(compareStatus);
    expect(sorted).toEqual(["red", "yellow", "unknown", "green", "not_configured"]);
  });
});

describe("cardStatuses (KOBE-948)", () => {
  const def = (id: string, card: SystemCheckDef["card"]) =>
    ({ id, card }) as unknown as SystemCheckDef;
  const checks = [
    def("a", "compute"),
    def("b", "compute"),
    def("c", "storage"),
    def("d", "storage"),
  ];

  it("rates each card by its counted checks only", () => {
    const out = cardStatuses(
      [
        { id: "a", status: "green" },
        { id: "b", status: "not_configured" },
        { id: "c", status: "not_configured" },
        { id: "d", status: "not_configured" },
      ],
      checks,
    );
    expect(out.compute).toBe("green");
    // Every storage check not configured: nothing counted.
    expect(out.storage).toBe("unknown");
    // A card with no checks at all.
    expect(out.security).toBe("unknown");
    expect(Object.keys(out).sort()).toEqual([...CHECK_CARDS].sort());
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
    const ok = await postgresCheck.run(ctx());
    expect(ok.status).toBe("green");
    expect(ok.value).toMatch(/^\d+ ms$/);
  });

  it("is yellow past the slow threshold in force (KOBE-928)", async () => {
    const slow = db(() => new Promise((r) => setTimeout(() => r({ rows: [] }), 20)));
    const thresholds = parseThresholds('{"postgres":{"slowMs":1}}');
    expect((await postgresCheck.run(ctx({ db: slow, thresholds }))).status).toBe("yellow");
    expect(postgresCheck.threshold(thresholds)).toBe(
      "Problem: not reachable; warning: slower than 1 ms",
    );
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
    expect(await run(100, 0)).toEqual({ status: "green", label: "Answering", value: "0 %" });
    expect((await run(100, 15)).status).toBe("yellow");
    expect(await run(10, 6)).toEqual({
      status: "red",
      label: "6 of 10 calls failed in the last hour",
      value: "60 %",
    });
    // Too few calls to judge.
    expect((await run(3, 3)).status).toBe("green");
  });

  it("applies the thresholds in force (KOBE-928)", async () => {
    const thresholds = parseThresholds('{"model_providers":{"errorShareYellow":0.01}}');
    const r = await modelProvidersCheck.run(
      ctx({
        db: gateway({ desired: 2, synced: 2, error: null, attempt: null }),
        providerCalls: async () => ({ calls: 100, errors: 2 }),
        thresholds,
      }),
    );
    expect(r.status).toBe("yellow");
    expect(modelProvidersCheck.threshold(thresholds)).toBe(
      "Problem: 50 % of calls failed in the last hour; warning: 1 % (at least 5 calls)",
    );
  });
});

describe("background jobs (KOBE-928, SH-1 ac-3)", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const ago = (s: number) => new Date(now.getTime() - s * 1000);
  const row = (over: Partial<JobRunRow> = {}): JobRunRow => ({
    job: "audit-anchor",
    intervalS: 300,
    lastStartedAt: ago(10),
    lastSucceededAt: ago(10),
    lastFailedAt: null,
    failuresInRow: 0,
    lastErrorClass: null,
    ...over,
  });
  const run = (rows: JobRunRow[] | undefined) =>
    backgroundJobsCheck.run(ctx({ now, ...(rows ? { jobRuns: async () => rows } : {}) }));

  it("is green while every job succeeds within its interval", async () => {
    expect(
      await run([
        row(),
        row({ job: "retention", intervalS: 86_400, lastSucceededAt: ago(80_000) }),
      ]),
    ).toEqual({
      status: "green",
      label: "All 2 jobs on schedule",
      value: "2 of 2 OK",
    });
  });

  it("is yellow for a job with no success in 2× its interval", async () => {
    expect(
      await run([
        row(),
        row({ job: "connector-refresh", intervalS: 60, lastSucceededAt: ago(150) }),
      ]),
    ).toEqual({
      status: "yellow",
      label: "connector-refresh (overdue)",
      value: "1 of 2 OK",
    });
  });

  it("is red at 3× its interval or 3 failures in a row, naming the failure class only", async () => {
    expect((await run([row({ lastSucceededAt: ago(901) })])).status).toBe("red");
    expect(
      await run([
        row({ failuresInRow: 3, lastFailedAt: ago(5), lastErrorClass: "database" }),
        row({ job: "audit-pii", failuresInRow: 1, lastErrorClass: "network" }),
      ]),
    ).toEqual({ status: "red", label: "audit-anchor (database error)", value: "1 of 2 OK" });
  });

  it("is unknown with no record or no source", async () => {
    expect(await run([])).toEqual({ status: "unknown", label: "No job runs recorded yet" });
    expect((await run(undefined)).status).toBe("unknown");
  });

  it("measures a job that never succeeded from its first start", () => {
    const t = DEFAULT_THRESHOLDS.background_jobs;
    expect(jobStatus(row({ lastSucceededAt: null, lastStartedAt: ago(30) }), now, t)).toBe("green");
    expect(jobStatus(row({ lastSucceededAt: null, lastStartedAt: ago(1000) }), now, t)).toBe("red");
    expect(jobStatus(row({ lastSucceededAt: null, lastStartedAt: null }), now, t)).toBe("green");
  });
});

describe("check metadata (KOBE-928, SH-1 ac-1)", () => {
  it("keeps the KOBE-852 ids and titles and gives every check a card, interval, docs and threshold", () => {
    // SH-1's first; SH-2 and SH-3 append theirs (each pins its own list).
    expect(SYSTEM_CHECKS.slice(0, 6).map((c) => [c.id, c.title])).toEqual([
      ["nodes", "Nodes"],
      ["deployments", "Kaiju services"],
      ["postgres", "Postgres"],
      ["team_reconcile", "Workspace namespaces"],
      ["model_providers", "Model providers"],
      ["background_jobs", "Background jobs"],
    ]);
    for (const c of SYSTEM_CHECKS) {
      expect(CHECK_CARDS).toContain(c.card);
      expect([FAST_INTERVAL_MS, SLOW_INTERVAL_MS]).toContain(c.intervalMs);
      expect(c.docs).toMatch(/^\/docs\/admin\/system-health#[a-z-]+$/);
      expect(c.href === null || c.href.startsWith("/admin/site/")).toBe(true);
      expect(c.threshold(DEFAULT_THRESHOLDS)).not.toBe("");
      expect(new Set(SYSTEM_CHECKS.map((x) => x.id)).size).toBe(SYSTEM_CHECKS.length);
    }
  });
});

describe("runSystemChecks", () => {
  it("runs the minimal set in order, each failure or timeout its own unknown answer", async () => {
    expect(SYSTEM_CHECKS.slice(0, 6).map((c) => c.id)).toEqual([
      "nodes",
      "deployments",
      "postgres",
      "team_reconcile",
      "model_providers",
      "background_jobs",
    ]);
    const meta = {
      card: "services",
      intervalMs: FAST_INTERVAL_MS,
      href: null,
      docs: "/docs/admin/system-health#x",
      threshold: () => null,
    } as const;
    const throws: SystemCheckDef = {
      ...meta,
      id: "throws",
      title: "Throws",
      run: async () => {
        throw new Error("boom");
      },
    };
    const hangs: SystemCheckDef = {
      ...meta,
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
      {
        id: "postgres",
        title: "Postgres",
        status: "green",
        label: "Reachable",
        value: expect.stringMatching(/ ms$/),
      },
    ]);
    expect(failed.sort()).toEqual(["hangs", "throws"]);
  });
});
