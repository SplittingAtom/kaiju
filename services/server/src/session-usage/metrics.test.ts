import { describe, expect, it } from "vitest";
import { KubeApiError } from "../sandbox/kube.js";
import { createFakeKube } from "../testing/fake-kube.js";
import { createMetricsReader, METRICS_API_VERSION, unavailableReason } from "./metrics.js";

const NS = "kaiju-team-finance";

function seeded() {
  const kube = createFakeKube();
  // As gate1's metrics-server answers for a gVisor sandbox pod (labels copied from the pod).
  kube.seed({
    apiVersion: METRICS_API_VERSION,
    kind: "PodMetrics",
    metadata: {
      name: "u-alice",
      namespace: NS,
      labels: { "agents.x-k8s.io/claim-uid": "claim-a" },
    },
    containers: [{ name: "agent", usage: { cpu: "654664697n", memory: "888492Ki" } }],
  } as never);
  kube.seed({
    apiVersion: METRICS_API_VERSION,
    kind: "PodMetrics",
    metadata: { name: "kaiju-sandbox-warm", namespace: NS },
    containers: [{ name: "agent", usage: { cpu: "5m", memory: "155Mi" } }],
  } as never);
  kube.seed({
    apiVersion: METRICS_API_VERSION,
    kind: "NodeMetrics",
    metadata: { name: "node-b" },
    usage: { cpu: "2664m", memory: "8298Mi" },
  } as never);
  kube.seed({
    apiVersion: METRICS_API_VERSION,
    kind: "NodeMetrics",
    metadata: { name: "node-a" },
    usage: { cpu: "1137092781n", memory: "5767Mi" },
  } as never);
  kube.seed({
    apiVersion: "v1",
    kind: "Node",
    metadata: { name: "node-a" },
    status: { allocatable: { cpu: "8", memory: "16Gi" } },
  } as never);
  return kube;
}

describe("metrics reader (KOBE-851)", () => {
  it("reads per-pod usage with the claim UID, and node usage with capacity when known", async () => {
    const reader = createMetricsReader({ kube: seeded(), enabled: true });
    expect(await reader.pods(NS)).toEqual({
      available: true,
      pods: [
        { name: "u-alice", claimUid: "claim-a", cpuCores: 0.655, memoryBytes: 888492 * 1024 },
        { name: "kaiju-sandbox-warm", cpuCores: 0.005, memoryBytes: 155 * 2 ** 20 },
      ],
    });
    expect(await reader.nodes()).toEqual({
      available: true,
      nodes: [
        {
          name: "node-a",
          cpuCores: 1.137,
          memoryBytes: 5767 * 2 ** 20,
          cpuAllocatableCores: 8,
          memoryAllocatableBytes: 16 * 2 ** 30,
        },
        { name: "node-b", cpuCores: 2.664, memoryBytes: 8298 * 2 ** 20 },
      ],
    });
  });

  it("asks the metrics API at most once per namespace per TTL, however many consoles poll", async () => {
    const kube = seeded();
    let t = 0;
    const reader = createMetricsReader({ kube, enabled: true, ttlMs: 15_000, now: () => t });
    await Promise.all([reader.pods(NS), reader.pods(NS), reader.pods(NS)]);
    t = 14_000;
    await reader.pods(NS);
    const lists = () => kube.calls.filter((c) => c.verb === "list" && c.kind === "PodMetrics");
    expect(lists()).toHaveLength(1);
    t = 15_001;
    await reader.pods(NS);
    expect(lists()).toHaveLength(2);
    await reader.pods("kaiju-team-other");
    expect(lists()).toHaveLength(3);
  });

  it("degrades to not available when the metrics API is missing, forbidden or failing", async () => {
    const kube = seeded();
    const reader = createMetricsReader({ kube, enabled: true, ttlMs: 0 });
    kube.seed({ apiVersion: "v1", kind: "Namespace", metadata: { name: NS } } as never);
    kube.failNext("list", "PodMetrics", 404);
    expect(await reader.pods(NS)).toEqual({ available: false, reason: "no_metrics_api" });
    kube.failNext("list", "PodMetrics", 403);
    expect(await reader.pods(NS)).toEqual({ available: false, reason: "forbidden" });
    kube.failNext("list", "NodeMetrics", 503);
    expect(await reader.nodes()).toEqual({ available: false, reason: "no_metrics_api" });
    kube.failNext("list", "NodeMetrics", 500);
    expect(await reader.nodes()).toEqual({ available: false, reason: "error" });
  });

  it("counts a Workspace whose namespace does not exist yet as no pods, not forbidden (review M1)", async () => {
    const kube = seeded();
    const reader = createMetricsReader({ kube, enabled: true, ttlMs: 0 });
    // Never woke a sandbox: no namespace, so no RoleBinding there, so the list is refused.
    kube.failNext("list", "PodMetrics", 403);
    expect(await reader.pods("kaiju-team-fresh")).toEqual({ available: true, pods: [] });
    kube.failNext("list", "PodMetrics", 404);
    expect(await reader.pods("kaiju-team-fresh")).toEqual({ available: true, pods: [] });
    // An existing namespace that refuses it is a real missing grant.
    kube.seed({ apiVersion: "v1", kind: "Namespace", metadata: { name: NS } } as never);
    kube.failNext("list", "PodMetrics", 403);
    expect(await reader.pods(NS)).toEqual({ available: false, reason: "forbidden" });
  });

  it("gives up on a hung metrics API after the per-call timeout (review L1)", async () => {
    const kube = seeded();
    kube.list = () => new Promise(() => undefined);
    const reader = createMetricsReader({ kube, enabled: true, ttlMs: 0, callTimeoutMs: 50 });
    const started = Date.now();
    expect(await reader.pods(NS)).toEqual({ available: false, reason: "error" });
    expect(await reader.nodes()).toEqual({ available: false, reason: "error" });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("still answers node usage when the Node capacity cannot be read", async () => {
    const kube = seeded();
    kube.failNext("list", "Node", 403);
    const result = await createMetricsReader({ kube, enabled: true }).nodes();
    expect(result.available && result.nodes.map((n) => n.cpuAllocatableCores)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("reads nothing when the chart turned session metrics off", async () => {
    const kube = seeded();
    const reader = createMetricsReader({ kube, enabled: false });
    expect(await reader.pods(NS)).toEqual({ available: false, reason: "disabled" });
    expect(await reader.nodes()).toEqual({ available: false, reason: "disabled" });
    expect(kube.calls).toEqual([]);
  });

  it("maps client-node discovery failures for an unserved group", () => {
    expect(
      unavailableReason(new Error("Unrecognized API version and kind: metrics.k8s.io/v1beta1 X")),
    ).toBe("no_metrics_api");
    expect(unavailableReason(new KubeApiError(401, "no"))).toBe("forbidden");
    expect(unavailableReason(new Error("socket hang up"))).toBe("error");
  });

  // KOBE-852: the system health summary's node check reads the same Node list.
  it("reads every Node's conditions, nodes without metrics included, from one cached list", async () => {
    const kube = seeded();
    kube.seed({
      apiVersion: "v1",
      kind: "Node",
      metadata: { name: "node-c" },
      spec: { unschedulable: true },
      status: {
        conditions: [
          { type: "Ready", status: "False" },
          { type: "DiskPressure", status: "True" },
        ],
      },
    } as never);
    const reader = createMetricsReader({ kube, enabled: false, ttlMs: 15_000, now: () => 0 });
    expect(await reader.nodeStatus()).toEqual({
      available: true,
      nodes: [
        {
          name: "node-a",
          ready: false,
          diskPressure: false,
          memoryPressure: false,
          pidPressure: false,
          unschedulable: false,
        },
        {
          name: "node-c",
          ready: false,
          diskPressure: true,
          memoryPressure: false,
          pidPressure: false,
          unschedulable: true,
        },
      ],
    });
    await reader.nodeStatus();
    expect(kube.calls.filter((c) => c.verb === "list" && c.kind === "Node")).toHaveLength(1);
    const refused = seeded();
    refused.failNext("list", "Node", 403);
    expect(await createMetricsReader({ kube: refused, enabled: true }).nodeStatus()).toEqual({
      available: false,
      reason: "forbidden",
    });
  });
});
