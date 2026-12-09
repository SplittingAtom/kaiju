import { describe, expect, it } from "vitest";
import type { KubeObject } from "../../../sandbox/manifests.js";
import type { MetricsReader, NodeCondition } from "../../../session-usage/metrics.js";
import {
  clusterCtx,
  fakeProm,
  kubeError,
  minutesAgo,
  samples,
} from "../../../testing/cluster-health.js";
import {
  clockSkewCheck,
  metricsScrapeCheck,
  nodeDiskCheck,
  workspaceVolumesCheck,
} from "./prometheus-checks.js";
import type { PromResult } from "./prometheus.js";

// KOBE-929 (SH-2 ac-2): the Prometheus checks; unknown with a reason when Prometheus is unset or
// unreachable; node_disk falls back to DiskPressure (D1).

const unreachable: PromResult = { ok: false, reason: "unreachable" };
const notConfigured: PromResult = { ok: false, reason: "not_configured" };

const metrics = (diskPressure: boolean): MetricsReader => ({
  pods: async () => ({ available: true, pods: [] }),
  nodes: async () => ({ available: true, nodes: [] }),
  nodeStatus: async () => ({
    available: true,
    nodes: [
      {
        name: "node-a",
        ready: true,
        diskPressure,
        memoryPressure: false,
        pidPressure: false,
        unschedulable: false,
      } satisfies NodeCondition,
    ],
  }),
});

describe("node_disk", () => {
  const run = (r: PromResult, diskPressure = false) =>
    nodeDiskCheck.run(
      clusterCtx({ prometheus: fakeProm({ nodeDisk: r }) }, { metrics: metrics(diskPressure) }),
    );

  it.each([
    [[0.5, 0.79], "green", "Fullest node disk 79 % used"],
    [[0.5, 0.8], "yellow", "1 of 2 nodes filling up"],
    [[0.91, 0.95], "red", "2 of 2 nodes nearly out of disk"],
  ])("%j: %s", async (values, status, label) => {
    const r = await run(
      samples(
        ...values.map((v) => [v, { instance: "node-a:9100" }] as [number, Record<string, string>]),
      ),
    );
    expect(r).toMatchObject({ status, label });
    expect(r.label).not.toContain("9100");
  });

  it("without Prometheus: not configured, unknown when unreachable, or red from DiskPressure", async () => {
    expect(await run(notConfigured)).toEqual({
      status: "not_configured",
      label: "Prometheus not configured",
    });
    expect(await run(unreachable)).toEqual({
      status: "unknown",
      label: "Prometheus not reachable",
    });
    expect(await run(notConfigured, true)).toEqual({
      status: "red",
      label: "1 node low on disk (disk pressure)",
    });
    expect(await nodeDiskCheck.run(clusterCtx({}))).toEqual({
      status: "not_configured",
      label: "Prometheus not configured",
    });
  });

  it("is unknown when Prometheus has no node_exporter series", async () => {
    expect((await run(samples())).label).toBe("Prometheus has no node disk metrics");
  });
});

describe("workspace_volumes", () => {
  const NS = "kaiju-team-ws-a";
  const teams = [{ namespace: NS, slug: "ws-a" }];
  const pvc = (phase: string, created: number): KubeObject => ({
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "workspace-u-1", namespace: NS, creationTimestamp: minutesAgo(created) },
    status: { phase },
  });
  const run = (r: PromResult, pvcs: KubeObject[] = []) =>
    workspaceVolumesCheck.run(
      clusterCtx({ prometheus: fakeProm({ volumes: r }), fake: { teams, pvcs: { [NS]: pvcs } } }),
    );
  const use = (share: number, namespace = NS) =>
    samples([share, { namespace, persistentvolumeclaim: "w" }]);

  it.each([
    [0.5, "green", "Fullest workspace volume 50 % used"],
    [0.85, "yellow", "Volumes filling up in ws-a"],
    [0.95, "red", "Volumes nearly full in ws-a"],
  ])("%d used: %s", async (share, status, label) => {
    expect(await run(use(share))).toMatchObject({ status, label });
  });

  it("counts team namespaces only", async () => {
    expect((await run(use(0.99, "other"))).status).toBe("unknown");
  });

  it("reports a volume Pending over 10 minutes even without Prometheus", async () => {
    expect(await run(notConfigured, [pvc("Pending", 11)])).toEqual({
      status: "yellow",
      label: "Volumes stuck Pending in ws-a",
    });
    expect(await run(notConfigured, [pvc("Pending", 2), pvc("Bound", 100)])).toEqual({
      status: "not_configured",
      label: "Prometheus not configured; no volume Pending",
    });
    expect(await run(unreachable, [pvc("Bound", 100)])).toEqual({
      status: "unknown",
      label: "Prometheus not reachable; no volume Pending",
    });
  });

  it("asks Prometheus for team namespaces only (KOBE-950 ac-2)", async () => {
    const calls: Parameters<typeof fakeProm>[1] = [];
    await workspaceVolumesCheck.run(
      clusterCtx({ prometheus: fakeProm({}, calls), fake: { teams, pvcs: { [NS]: [] } } }),
    );
    expect(calls).toEqual([{ name: "volumes", params: { prefix: "kaiju-team-" } }]);
  });

  it("still judges the other namespaces when one fails (KOBE-950 ac-1)", async () => {
    const r = await workspaceVolumesCheck.run(
      clusterCtx({
        prometheus: fakeProm({ volumes: use(0.9) }),
        fake: {
          teams: [...teams, { namespace: "kaiju-team-ws-b", slug: "ws-b" }],
          pvcs: { [NS]: [], "kaiju-team-ws-b": kubeError(403) },
        },
      }),
    );
    expect(r).toMatchObject({
      status: "yellow",
      label: "Volumes filling up in ws-a (1 Workspace not read)",
    });
  });

  it("is unknown when the volumes cannot be listed", async () => {
    const r = await workspaceVolumesCheck.run(
      clusterCtx({ prometheus: fakeProm({}), fake: { teams, pvcs: kubeError(403) } }),
    );
    expect(r).toEqual({
      status: "unknown",
      label: "Kaiju has no permission to list workspace volumes",
    });
  });
});

describe("clock_skew", () => {
  const run = (r: PromResult) =>
    clockSkewCheck.run(clusterCtx({ prometheus: fakeProm({ clockSkew: r }) }));
  it.each([
    [0.1, "green", "Node clocks in step", "100 ms"],
    [0.6, "yellow", "Node clocks off by up to 600 ms", "600 ms"],
    [6, "red", "Node clocks off by up to 6.0 s", "6.0 s"],
  ])("%d s: %s", async (s, status, label, value) => {
    expect(await run(samples([s]))).toEqual({ status, label, value });
  });
  it("is not configured without Prometheus, unknown without its series", async () => {
    expect(await run(notConfigured)).toEqual({
      status: "not_configured",
      label: "Prometheus not configured",
    });
    expect((await run(unreachable)).status).toBe("unknown");
    expect((await run(samples())).label).toBe("Prometheus has no clock metrics");
  });
});

describe("metrics_scrape", () => {
  const run = (r: PromResult) =>
    metricsScrapeCheck.run(
      clusterCtx({ releaseNamespace: "kaiju", prometheus: fakeProm({ scrape: r }) }),
    );
  it("is green when every target is up, yellow when one is down", async () => {
    expect(await run(samples([1], [1]))).toEqual({
      status: "green",
      label: "All 2 Kaiju targets up",
      value: "2 of 2 up",
    });
    expect(await run(samples([1], [0, { instance: "node-a:8080" }]))).toEqual({
      status: "yellow",
      label: "1 of 2 Kaiju targets down",
      value: "1 of 2 up",
    });
  });
  it("is not configured without Prometheus, unknown when refused or without targets", async () => {
    expect(await run(notConfigured)).toEqual({
      status: "not_configured",
      label: "Prometheus not configured",
    });
    expect(await run({ ok: false, reason: "unauthorized" })).toEqual({
      status: "unknown",
      label: "Prometheus refused Kaiju's token",
    });
    expect((await run(samples())).label).toBe("Prometheus scrapes no Kaiju targets");
  });
});
