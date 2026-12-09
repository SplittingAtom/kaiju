import { describe, expect, it } from "vitest";
import type { KubeObject } from "../../../sandbox/manifests.js";
import { clusterCtx, kubeError, minutesAgo } from "../../../testing/cluster-health.js";
import type { ObjectStoreProbe, ProbeResult } from "./object-store.js";
import { longhornCheck, objectStoreCheck, sandboxEvictionsCheck } from "./volumes.js";

// KOBE-929 (SH-2 ac-3): longhorn (CRD absent: unknown), sandbox_evictions and object_store.
// volume_loss reads Postgres: volumes.db.test.ts.

const volume = (robustness: string): KubeObject => ({
  apiVersion: "longhorn.io/v1beta2",
  kind: "Volume",
  metadata: { name: `pvc-${robustness}` },
  status: { robustness, state: "attached" },
});

describe("longhorn", () => {
  const run = (longhorn: KubeObject[] | Error, ns: string | null = "longhorn-system") =>
    longhornCheck.run(clusterCtx({ ...(ns ? { longhornNamespace: ns } : {}), fake: { longhorn } }));

  it.each([
    [["healthy", "healthy"], "green", "No degraded or faulted volumes"],
    [["healthy", "degraded"], "yellow", "1 volume degraded"],
    [["degraded", "faulted"], "red", "1 volume faulted"],
  ])("%j: %s", async (states, status, label) => {
    expect(await run(states.map(volume))).toMatchObject({ status, label });
  });

  it("is not configured when off; unknown when the CRD is absent and when not allowed", async () => {
    expect(await run([], null)).toEqual({
      status: "not_configured",
      label: "Longhorn check off (systemHealth.longhorn.enabled)",
    });
    expect(await run(kubeError(404))).toEqual({
      status: "unknown",
      label: "Longhorn volumes not available in this cluster",
    });
    expect(
      await run(new Error("Unrecognized API version and kind: longhorn.io/v1beta2 Volume")),
    ).toEqual({
      status: "unknown",
      label: "Longhorn volumes not available in this cluster",
    });
    expect((await run(kubeError(403))).label).toBe(
      "Kaiju has no permission to list Longhorn volumes",
    );
  });
});

describe("sandbox_evictions", () => {
  const NS = "kaiju-team-ws-a";
  const event = (reason: string, minutes: number): KubeObject => ({
    apiVersion: "v1",
    kind: "Event",
    metadata: { name: `e-${reason}-${minutes}`, namespace: NS },
    reason,
    lastTimestamp: minutesAgo(minutes),
  });
  const run = (events: KubeObject[] | Error) =>
    sandboxEvictionsCheck.run(
      clusterCtx({
        fake: {
          teams: [{ namespace: NS, slug: "ws-a" }],
          events: events instanceof Error ? events : { [NS]: events },
        },
      }),
    );

  it("counts Evicted events of the last 24 hours", async () => {
    expect(await run([event("Scheduled", 5), event("Evicted", 25 * 60)])).toEqual({
      status: "green",
      label: "No sandbox evictions recorded",
      value: "0",
    });
    expect(await run([event("Evicted", 5)])).toEqual({
      status: "yellow",
      label: "1 sandbox pod evicted in ws-a",
      value: "1",
    });
    const ten = Array.from({ length: 10 }, (_, i) => event("Evicted", i));
    expect((await run(ten)).status).toBe("red");
  });

  it("still counts the other namespaces when one fails (KOBE-950 ac-1)", async () => {
    const r = await sandboxEvictionsCheck.run(
      clusterCtx({
        fake: {
          teams: [
            { namespace: NS, slug: "ws-a" },
            { namespace: "kaiju-team-ws-b", slug: "ws-b" },
          ],
          events: { [NS]: [event("Evicted", 5)], "kaiju-team-ws-b": new Error("timed out") },
        },
      }),
    );
    expect(r).toEqual({
      status: "yellow",
      label: "1 sandbox pod evicted in ws-a (1 Workspace not read)",
      value: "1",
    });
  });

  it("is unknown when events cannot be listed", async () => {
    expect((await run(kubeError(403))).label).toBe("Kaiju has no permission to list events");
  });
});

describe("object_store", () => {
  const probe = (r: ProbeResult): ObjectStoreProbe => ({ probe: async () => r });
  const run = (r: ProbeResult) => objectStoreCheck.run(clusterCtx({ objectStore: probe(r) }));

  it("is green when the probe passes, yellow over 5 s", async () => {
    expect(await run({ ok: true, ms: 120 })).toEqual({
      status: "green",
      label: "Bucket readable and writable",
      value: "120 ms",
    });
    expect(await run({ ok: true, ms: 6200 })).toEqual({
      status: "yellow",
      label: "Answering slowly (6.2 s)",
      value: "6200 ms",
    });
  });

  it("is red naming the failed step, never the error", async () => {
    expect(await run({ ok: false, step: "get", denied: false, ms: 3000 })).toMatchObject({
      status: "red",
      label: "Reading from the bucket failed",
    });
    expect(await run({ ok: false, step: "put", denied: true, ms: 40 })).toMatchObject({
      status: "red",
      label: "Writing to the bucket failed: access denied",
    });
  });

  it("is not configured without object storage", async () => {
    expect(await objectStoreCheck.run(clusterCtx({}))).toEqual({
      status: "not_configured",
      label: "Object storage not configured",
    });
  });
});
