import { describe, expect, it } from "vitest";
import { LABEL_TEAM_ID, LABEL_TEAM_NAMESPACE } from "../sandbox/constants.js";
import { createFakeKube, type FakeKube } from "../testing/fake-kube.js";
import { OTHER_TEAM, TEAM } from "../testing/sandbox-fixtures.js";
import { NAMESPACE_STUCK_MS, remainingOf, teardownNamespace } from "./kubernetes.js";
import type { KubernetesProgress } from "./progress.js";

/** KOBE-795 (spec delete-workspace §5.9): one poll of the Kubernetes step against a fake API. */
const NS = "kaiju-team-finance";
const T0 = new Date("2026-11-29T10:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

const log = { info: () => undefined, warn: () => undefined, error: () => undefined };

function seedNamespace(
  kube: FakeKube,
  labels: Record<string, string> = { [LABEL_TEAM_NAMESPACE]: "true", [LABEL_TEAM_ID]: TEAM.id },
  more: { finalizers?: string[]; name?: string } = {},
) {
  const name = more.name ?? NS;
  kube.seed({
    apiVersion: "v1",
    kind: "Namespace",
    metadata: { name, labels, ...(more.finalizers ? { finalizers: more.finalizers } : {}) },
  });
  kube.seed({
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: { name: "workspace-u-1", namespace: name },
  });
}

function deps(kube: FakeKube) {
  let checks = 0;
  let locked = 0;
  return {
    kube,
    prefix: "kaiju-team-" as const,
    releaseNamespace: "kaiju",
    log,
    checkAdmission: async () => {
      checks += 1;
    },
    underHoldLock: <T>(fn: () => Promise<T>) => {
      locked += 1;
      return fn();
    },
    checks: () => checks,
    locked: () => locked,
  };
}

const deletes = (kube: FakeKube) => kube.calls.filter((c) => c.verb === "delete");

describe("teardownNamespace (KOBE-795)", () => {
  it("is a no-op for a Workspace that never had a namespace (ac-4)", async () => {
    const kube = createFakeKube();
    const d = deps(kube);
    const r = await teardownNamespace(d, TEAM, null, T0);
    expect(r).toEqual({ done: true, record: null, stuckNow: false });
    expect(deletes(kube)).toEqual([]);
    expect(d.checks()).toBe(0);
  });

  it("deletes the team's own namespace in the foreground by UID, then polls until it is gone (ac-2, ac-3)", async () => {
    const kube = createFakeKube();
    seedNamespace(kube, undefined, { finalizers: ["kubernetes"] });
    const uid = kube.peek({ apiVersion: "v1", kind: "Namespace", name: NS })?.metadata.uid;
    const d = deps(kube);
    const first = await teardownNamespace(d, TEAM, null, T0);
    expect(first.done).toBe(false);
    expect(first.record).toEqual({
      namespace: NS,
      deleteRequestedAt: T0.toISOString(),
      stuckAt: null,
      remaining: [],
      finalizers: [],
    });
    expect(deletes(kube)).toEqual([
      {
        verb: "delete",
        kind: "Namespace",
        apiVersion: "v1",
        name: NS,
        uid,
        propagationPolicy: "Foreground",
      },
    ]);
    expect(d.checks()).toBe(1);
    // The delete ran under the job's legal-hold lock (review H1).
    expect(d.locked()).toBe(1);
    // Terminating: polled, never deleted again.
    const second = await teardownNamespace(d, TEAM, first.record, later(60_000));
    expect(second).toEqual({ done: false, record: first.record, stuckNow: false });
    expect(deletes(kube)).toHaveLength(1);
    // The namespace controller finishes: the PVCs went with it.
    const ns = kube.peek({ apiVersion: "v1", kind: "Namespace", name: NS });
    if (!ns) throw new Error("namespace missing");
    kube.seed({ ...ns, metadata: { ...ns.metadata, finalizers: [] } });
    await kube.delete({ apiVersion: "v1", kind: "Namespace", name: NS });
    expect(kube.all("PersistentVolumeClaim")).toEqual([]);
    const third = await teardownNamespace(d, TEAM, second.record, later(120_000));
    expect(third).toEqual({ done: true, record: first.record, stuckNow: false });
  });

  it("never deletes a namespace whose team-id label names another team, or that is not a team namespace", async () => {
    for (const labels of [
      { [LABEL_TEAM_NAMESPACE]: "true", [LABEL_TEAM_ID]: OTHER_TEAM.id },
      { [LABEL_TEAM_ID]: TEAM.id },
      {},
    ]) {
      const kube = createFakeKube();
      seedNamespace(kube, labels);
      const d = deps(kube);
      const r = await teardownNamespace(d, TEAM, null, T0);
      expect(r).toEqual({ done: true, record: null, stuckNow: false });
      expect(deletes(kube)).toEqual([]);
      expect(kube.all("Namespace")).toHaveLength(1);
    }
  });

  it("deletes nothing when the namespace changed between the read and the delete (409)", async () => {
    const kube = createFakeKube();
    seedNamespace(kube);
    const ns = kube.peek({ apiVersion: "v1", kind: "Namespace", name: NS });
    if (!ns) throw new Error("namespace missing");
    const d = {
      ...deps(kube),
      checkAdmission: async () => {
        // Changes the namespace after it was read, before the delete.
        kube.seed({
          ...ns,
          metadata: { ...ns.metadata, labels: { [LABEL_TEAM_ID]: OTHER_TEAM.id } },
        });
      },
    };
    const r = await teardownNamespace(d, TEAM, null, T0);
    expect(r.done).toBe(false);
    expect(kube.all("Namespace")).toHaveLength(1);
    expect(kube.all("PersistentVolumeClaim")).toHaveLength(1);
    // Next tick reads the new labels and leaves it alone.
    expect((await teardownNamespace(deps(kube), TEAM, r.record, later(60_000))).done).toBe(true);
    expect(kube.all("Namespace")).toHaveLength(1);
  });

  it("refuses to delete when the admission check fails, and deletes nothing", async () => {
    const kube = createFakeKube();
    seedNamespace(kube);
    const d = {
      ...deps(kube),
      checkAdmission: async () => {
        throw new Error("policy not in effect");
      },
    };
    await expect(teardownNamespace(d, TEAM, null, T0)).rejects.toThrow(/policy not in effect/);
    expect(deletes(kube)).toEqual([]);
  });

  it("after 30 minutes in Terminating records what is left, alerts once, keeps polling and never removes finalizers (ac-3)", async () => {
    const kube = createFakeKube();
    seedNamespace(kube, undefined, { finalizers: ["example.com/hold"] });
    const d = deps(kube);
    const first = await teardownNamespace(d, TEAM, null, T0);
    // The namespace controller reports what it waits for.
    const ns = kube.peek({ apiVersion: "v1", kind: "Namespace", name: NS });
    if (!ns) throw new Error("namespace missing");
    kube.seed({
      ...ns,
      spec: { finalizers: ["kubernetes"] },
      status: {
        phase: "Terminating",
        conditions: [
          {
            type: "NamespaceDeletionDiscoveryFailure",
            status: "False",
            message: "All resources discovered",
          },
          {
            type: "NamespaceContentRemaining",
            status: "True",
            message:
              "Some resources are remaining: persistentvolumeclaims. has 1 resource instances",
          },
          {
            type: "NamespaceFinalizersRemaining",
            status: "True",
            message:
              "Some content in the namespace has finalizers remaining: kubernetes.io/pvc-protection in 1 resource instances",
          },
        ],
      },
    });
    const before = await teardownNamespace(d, TEAM, first.record, later(NAMESPACE_STUCK_MS - 1));
    expect(before.stuckNow).toBe(false);
    expect(before.record?.stuckAt).toBeNull();
    const stuck = await teardownNamespace(d, TEAM, before.record, later(NAMESPACE_STUCK_MS));
    expect(stuck.done).toBe(false);
    expect(stuck.stuckNow).toBe(true);
    expect(stuck.record).toEqual({
      namespace: NS,
      deleteRequestedAt: T0.toISOString(),
      stuckAt: later(NAMESPACE_STUCK_MS).toISOString(),
      remaining: [
        "NamespaceContentRemaining: Some resources are remaining: persistentvolumeclaims. has 1 resource instances",
        "NamespaceFinalizersRemaining: Some content in the namespace has finalizers remaining: kubernetes.io/pvc-protection in 1 resource instances",
      ],
      finalizers: ["example.com/hold", "kubernetes"],
    } satisfies KubernetesProgress);
    const again = await teardownNamespace(
      d,
      TEAM,
      stuck.record,
      later(NAMESPACE_STUCK_MS + 60_000),
    );
    expect(again).toEqual({ done: false, record: stuck.record, stuckNow: false });
    // Never a patch (finalizer removal) and never a second delete.
    expect(kube.calls.filter((c) => c.verb === "patch")).toEqual([]);
    expect(deletes(kube)).toHaveLength(1);
    expect(
      kube.peek({ apiVersion: "v1", kind: "Namespace", name: NS })?.metadata.finalizers,
    ).toEqual(["example.com/hold"]);
  });

  it("counts the wait from the first time it saw a namespace someone else started deleting", async () => {
    const kube = createFakeKube();
    seedNamespace(kube, undefined, { finalizers: ["x"] });
    await kube.delete({ apiVersion: "v1", kind: "Namespace", name: NS });
    kube.calls.length = 0;
    const r = await teardownNamespace(deps(kube), TEAM, null, T0);
    expect(r.record?.deleteRequestedAt).toBe(T0.toISOString());
    expect(deletes(kube)).toEqual([]);
  });

  it("keeps the namespace name (it carries the slug) out of what it records", () => {
    const out = remainingOf({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: { name: NS },
      status: {
        conditions: [
          {
            type: "NamespaceDeletionContentFailure",
            status: "True",
            message: `unexpected items still remain in namespace: ${NS} for gvr: /v1, Resource=pods`,
          },
        ],
      },
    });
    expect(out.remaining).toEqual([
      "NamespaceDeletionContentFailure: unexpected items still remain in namespace: <namespace> for gvr: /v1, Resource=pods",
    ]);
  });

  it("keeps only names and messages, bounded", () => {
    const out = remainingOf({
      apiVersion: "v1",
      kind: "Namespace",
      metadata: { name: NS, finalizers: Array.from({ length: 30 }, (_, i) => `f${i}`) },
      status: {
        conditions: [
          { type: "NamespaceContentRemaining", status: "True", message: "x".repeat(900) },
        ],
      },
    });
    expect(out.finalizers).toHaveLength(20);
    expect(out.remaining[0]?.length).toBe(500);
  });
});
