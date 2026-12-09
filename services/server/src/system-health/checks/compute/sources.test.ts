import { describe, expect, it } from "vitest";
import { createFakeKube } from "../../../testing/fake-kube.js";
import { fakeReader, pod } from "../../../testing/cluster-health.js";
import { LABEL_TEAM_ID, LABEL_TEAM_NAMESPACE, sandboxNames } from "../../../sandbox/constants.js";
import {
  FAST_INTERVAL_MS,
  SLOW_INTERVAL_MS,
  SYSTEM_CHECKS,
  SYSTEM_HEALTH_DOCS,
} from "../../checks.js";
import { DEFAULT_THRESHOLDS, parseThresholds } from "../../thresholds.js";
import { DOCS_PAGE, FAST_MS, mapLimit, SLOW_MS, someOf } from "./common.js";
import { SH2_CHECKS } from "./index.js";
import {
  createKubeHealthReader,
  HealthMemory,
  kaijuPods,
  KUBE_LIST_MAX_ITEMS,
  KUBE_LIST_PAGE_SIZE,
  readFailure,
  readTeams,
} from "./sources.js";
import { withUnread } from "./common.js";
import { KubeApiError } from "../../../sandbox/kube.js";

// KOBE-929 (SH-2): sources, helpers and registration of the compute and storage checks.

describe("registration", () => {
  it("adds every SH-2 check once, with the engine's intervals and guide page", () => {
    expect(SH2_CHECKS.map((c) => c.id)).toEqual([
      "node_allocation",
      "restarts",
      "versions",
      "isolation",
      "node_images",
      "sandbox_pods",
      "sandbox_wakes",
      "warm_pool",
      "node_disk",
      "workspace_volumes",
      "volume_loss",
      "longhorn",
      "object_store",
      "sandbox_evictions",
      "metrics_scrape",
      "clock_skew",
    ]);
    for (const c of SH2_CHECKS) expect(SYSTEM_CHECKS).toContain(c);
    expect([FAST_MS, SLOW_MS, DOCS_PAGE]).toEqual([
      FAST_INTERVAL_MS,
      SLOW_INTERVAL_MS,
      SYSTEM_HEALTH_DOCS,
    ]);
    const slow = SH2_CHECKS.filter((c) => c.intervalMs === SLOW_MS).map((c) => c.id);
    expect(slow).toEqual(["object_store", "sandbox_evictions"]);
    for (const c of SH2_CHECKS) expect(c.threshold(DEFAULT_THRESHOLDS)).not.toBe("");
  });

  it("takes threshold overrides for its checks and keeps yellow below red", () => {
    expect(parseThresholds('{"node_disk":{"usedShareYellow":0.7}}').node_disk.usedShareYellow).toBe(
      0.7,
    );
    expect(() => parseThresholds('{"node_disk":{"usedShareYellow":0.95}}')).toThrow(
      /must not exceed/,
    );
    expect(() => parseThresholds('{"warm_pool":{"nope":1}}')).toThrow(/warm_pool/);
  });
});

describe("kaijuPods", () => {
  const labelled = (name: string, instance: string) =>
    pod(name, {
      component: "server",
      labels: { "app.kubernetes.io/instance": instance, "app.kubernetes.io/name": "kaiju" },
    });

  it("keeps the pods of this server's own release", () => {
    const items = [
      labelled("self", "rel"),
      labelled("web", "rel"),
      labelled("other", "rel2"),
      pod("x"),
    ];
    expect(kaijuPods(items, "self").map((p) => p.metadata.name)).toEqual(["self", "web"]);
    // Own pod not found: every pod with a component label.
    expect(kaijuPods(items, "gone").map((p) => p.metadata.name)).toEqual(["self", "web", "other"]);
  });
});

describe("createKubeHealthReader", () => {
  it("lists with list only, shares a read within its TTL and finds team namespaces", async () => {
    const kube = createFakeKube();
    kube.seed({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: {
        name: "kaiju-team-ws-a",
        labels: {
          [LABEL_TEAM_NAMESPACE]: "true",
          [LABEL_TEAM_ID]: "0f0e4f1e-1111-4222-8333-944455556666",
        },
      },
    });
    let t = 0;
    const r = createKubeHealthReader({
      kube,
      releaseNamespace: "kaiju",
      names: sandboxNames("kaiju-team-"),
      now: () => t,
    });
    await r.nodes();
    await r.nodes();
    t = 20_000;
    await r.nodes();
    expect(kube.calls.filter((c) => c.kind === "Node")).toHaveLength(2);
    expect(kube.calls.every((c) => c.verb === "list")).toBe(true);
    expect(await r.teamNamespaces()).toEqual([{ namespace: "kaiju-team-ws-a", slug: "ws-a" }]);
  });
});

describe("createKubeHealthReader bounded reads (KOBE-950 ac-3)", () => {
  it("aborts a list that runs past its timeout, and pages it", async () => {
    const seen: { signal?: AbortSignal; pageSize?: number; maxItems?: number }[] = [];
    const kube = {
      ...createFakeKube(),
      list: (_a: string, _k: string, _n?: string, _s?: string, o?: (typeof seen)[number]) => {
        seen.push(o ?? {});
        return new Promise<never>(() => undefined); // ignores the signal: the reader still gives up
      },
    };
    const r = createKubeHealthReader({
      kube,
      releaseNamespace: "kaiju",
      names: sandboxNames("kaiju-team-"),
      timeoutMs: 30,
    });
    await expect(r.teamPods("kaiju-team-ws-a")).rejects.toThrow(/timed out/);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.signal?.aborted).toBe(true);
    expect(seen[0]?.pageSize).toBe(KUBE_LIST_PAGE_SIZE);
    expect(seen[0]?.maxItems).toBe(KUBE_LIST_MAX_ITEMS);
    expect(r.teamNamespacePrefix).toBe("kaiju-team-");
  });
});

describe("readTeams (KOBE-950 ac-1)", () => {
  const teams = [
    { namespace: "kaiju-team-ws-a", slug: "ws-a" },
    { namespace: "kaiju-team-ws-b", slug: "ws-b" },
  ];
  const reader = fakeReader({ teams });

  it("keeps the namespaces that answered and names the ones that did not", async () => {
    const r = await readTeams(reader, "pods", async (ns) => {
      if (ns === "kaiju-team-ws-b") throw new KubeApiError(403, "forbidden");
      return [ns];
    });
    expect(r).toEqual({
      ok: true,
      teams: [{ team: teams[0], items: ["kaiju-team-ws-a"] }],
      failed: [teams[1]],
    });
    expect(withUnread({ status: "green", label: "Fine" }, r.ok ? r.failed : [])).toEqual({
      status: "green",
      label: "Fine (1 Workspace not read)",
    });
  });

  it("fails when every namespace failed, with the first reason", async () => {
    const r = await readTeams(reader, "pods", async () => {
      throw new KubeApiError(403, "https://kube.example.test forbidden");
    });
    expect(r).toEqual({ ok: false, reason: "Kaiju has no permission to list pods" });
  });

  it("succeeds with no team namespaces at all", async () => {
    expect(await readTeams(fakeReader({ teams: [] }), "pods", async () => [])).toEqual({
      ok: true,
      teams: [],
      failed: [],
    });
  });
});

describe("readFailure", () => {
  it("is a fixed sentence, never the error's text", () => {
    expect(readFailure(new KubeApiError(403, "https://kube.example.test forbidden"), "nodes")).toBe(
      "Kaiju has no permission to list nodes",
    );
    expect(readFailure(new Error("connect ECONNREFUSED"), "nodes")).toBe("Couldn't list nodes");
  });
});

describe("HealthMemory", () => {
  it("measures how long a condition holds and forgets it when it ends", () => {
    const m = new HealthMemory();
    expect(m.heldFor("k", true, 1000)).toBe(0);
    expect(m.heldFor("k", true, 5000)).toBe(4000);
    expect(m.heldFor("k", false, 6000)).toBeNull();
    expect(m.heldFor("k", true, 7000)).toBe(0);
    m.keepOnly("k", new Set());
    expect(m.heldFor("k", true, 9000)).toBe(0);
  });
});

describe("helpers", () => {
  it("someOf names at most three", () => {
    expect(someOf(["a", "b", "a"])).toBe("a, b");
    expect(someOf(["a", "b", "c", "d", "e"])).toBe("a, b, c and 2 more");
  });
  it("mapLimit keeps the order", async () => {
    expect(await mapLimit([3, 1, 2], 2, async (n) => n * 2)).toEqual([6, 2, 4]);
  });
});
