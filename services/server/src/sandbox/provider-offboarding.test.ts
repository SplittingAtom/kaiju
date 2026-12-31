import { describe, expect, it } from "vitest";
import {
  createFakeKube,
  simulateAgentSandbox,
  type ControllerOptions,
  type FakeKube,
} from "../testing/fake-kube.js";
import { SETTINGS, TEAM, USER, gateFor, seedCluster } from "../testing/sandbox-fixtures.js";
import { ANNOTATION_TEAM_ID, ANNOTATION_USER_ID } from "./constants.js";
import { createSandboxProvider, workspacePvcName } from "./provider.js";

/** Offboarding (KOBE-28, D12): destroy the sandbox at once, keep its volume until deleted. */
const NS = "kaiju-team-finance";
const RETENTION = "persistentVolumeClaimRetentionPolicy";
const PVC = (name: string) => ({
  apiVersion: "v1",
  kind: "PersistentVolumeClaim",
  name,
  namespace: NS,
});

function setup(options: ControllerOptions = {}) {
  const kube = createFakeKube();
  seedCluster(kube);
  simulateAgentSandbox(kube, options);
  const provider = createSandboxProvider({
    kube,
    isolation: gateFor(kube),
    settings: SETTINGS,
    sleep: async () => undefined,
  });
  return { kube, provider };
}

/** agent-sandbox creates the PVC from the Sandbox's volumeClaimTemplate, owned by the Sandbox. */
function seedVolume(kube: FakeKube, sandboxName: string): string {
  const sandbox = kube.peek({
    apiVersion: "agents.x-k8s.io/v1beta1",
    kind: "Sandbox",
    name: sandboxName,
    namespace: NS,
  });
  const name = workspacePvcName(sandboxName);
  kube.seed({
    ...PVC(name),
    metadata: {
      name,
      namespace: NS,
      ownerReferences: [
        {
          apiVersion: "agents.x-k8s.io/v1beta1",
          kind: "Sandbox",
          name: sandboxName,
          uid: sandbox?.metadata.uid as string,
          controller: true,
        },
      ],
    },
  });
  return name;
}

describe("destroySandbox (D12)", () => {
  it("deletes the claim, Sandbox and pod at once but keeps the volume, detached from its owner", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, handle.sandboxName);

    const result = await provider.destroySandbox(TEAM, USER, { retainVolume: true });

    expect(result).toEqual({ sandboxId: handle.sandboxId, pvc });
    expect(kube.all("SandboxClaim")).toHaveLength(0);
    expect(kube.all("Sandbox")).toHaveLength(0);
    expect(kube.all("Pod")).toHaveLength(0);
    const volume = kube.peek(PVC(pvc));
    expect(volume).toBeDefined();
    expect(volume?.metadata.ownerReferences).toBeUndefined();
  });

  it("detaches the volume before deleting the claim (a failed detach loses nothing)", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, handle.sandboxName);
    kube.failNext("patch", "PersistentVolumeClaim", 500);

    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: true })).rejects.toThrow();

    expect(kube.all("SandboxClaim")).toHaveLength(1);
    expect(kube.peek(PVC(pvc))?.metadata.ownerReferences).toHaveLength(1);
    // Retrying works.
    await provider.destroySandbox(TEAM, USER, { retainVolume: true });
    expect(kube.all("SandboxClaim")).toHaveLength(0);
    expect(kube.peek(PVC(pvc))).toBeDefined();
  });

  it("sets the Sandbox's PVC retention to Retain before detaching (KOBE-1073)", async () => {
    // agent-sandbox re-adopts an unowned PVC that still carries its tracking label; with
    // `whenDeleted: Retain` (v1.0.15) it leaves the volume unowned instead.
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    seedVolume(kube, handle.sandboxName);
    kube.calls.length = 0;

    await provider.destroySandbox(TEAM, USER, { retainVolume: true });

    const writes = kube.calls.filter((c) => c.verb === "patch" || c.verb === "delete");
    expect(writes.slice(0, 3).map((c) => `${c.verb} ${c.kind}`)).toEqual([
      "patch Sandbox",
      "patch PersistentVolumeClaim",
      "delete SandboxClaim",
    ]);
  });

  it("puts Retain in the Sandbox's spec, and never when the volume goes too", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    seedVolume(kube, handle.sandboxName);
    const SBX = {
      apiVersion: "agents.x-k8s.io/v1beta1",
      kind: "Sandbox",
      name: handle.sandboxName,
      namespace: NS,
    };
    // Observe the Sandbox just before the claim's delete takes it away.
    let retention: unknown;
    const simulate = kube.afterWrite;
    kube.afterWrite = (o, fake) => {
      if (o.kind === "Sandbox") retention = (o.spec as Record<string, unknown>)[RETENTION];
      simulate?.(o, fake);
    };
    await provider.destroySandbox(TEAM, USER, { retainVolume: true });
    expect(retention).toEqual({ whenDeleted: "Retain" });

    const again = await provider.ensureSandbox(TEAM, USER);
    seedVolume(kube, again.sandboxName);
    kube.calls.length = 0;
    await provider.destroySandbox(TEAM, USER, { retainVolume: false });
    expect(kube.calls.some((c) => c.verb === "patch" && c.kind === "Sandbox")).toBe(false);
    expect(kube.peek(SBX)).toBeUndefined();
  });

  it("still detaches when the Sandbox is already gone, and stops when it cannot be patched", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, handle.sandboxName);
    kube.failNext("patch", "Sandbox", 500);
    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: true })).rejects.toThrow();
    expect(kube.all("SandboxClaim")).toHaveLength(1);
    expect(kube.peek(PVC(pvc))?.metadata.ownerReferences).toHaveLength(1);

    kube.failNext("patch", "Sandbox", 404);
    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: true })).resolves.toEqual({
      sandboxId: handle.sandboxId,
      pvc,
    });
    expect(kube.peek(PVC(pvc))?.metadata.ownerReferences).toBeUndefined();
  });

  it("still detaches when admission refuses the patch (a hibernated, stale template)", async () => {
    // A Sandbox suspended before the Site changed RuntimeClass keeps its old template until a
    // wake; the RuntimeClass policy refuses any update of it, so Kaiju detaches as before.
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, handle.sandboxName);
    kube.failNext("patch", "Sandbox", 422, 1, "ValidatingAdmissionPolicy denied request");

    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: true })).resolves.toEqual({
      sandboxId: handle.sandboxId,
      pvc,
    });
    expect(kube.peek(PVC(pvc))?.metadata.ownerReferences).toBeUndefined();
  });

  it("works on a hibernated sandbox and is idempotent once it is gone", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, handle.sandboxName);
    await provider.hibernateSandbox(TEAM, USER, handle.sandboxId);

    await provider.destroySandbox(TEAM, USER, { retainVolume: true });
    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: true })).resolves.toEqual({});
    expect(kube.peek(PVC(pvc))).toBeDefined();
  });

  it("fails (and the caller retries) when the claim cannot be deleted", async () => {
    const { kube, provider } = setup();
    await provider.ensureSandbox(TEAM, USER);
    kube.failNext("delete", "SandboxClaim", 500, 10);
    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: true })).rejects.toThrow(
      /could not be deleted/,
    );
  });

  it("does nothing for a user without a sandbox", async () => {
    const { kube, provider } = setup();
    await provider.ensureTeam(TEAM, await gateFor(kube).require());
    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: true })).resolves.toEqual({});
  });
});

describe("destroySandbox: a claim replaced while it runs (KOBE-739, review g72-4)", () => {
  it("stops before the pod and volume deletes and throws, deleting nothing of the new claim", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    seedVolume(kube, handle.sandboxName);
    // The claim under this name is replaced between the read and the delete (a 409 precondition).
    kube.failNext("delete", "SandboxClaim", 409, 1, "Precondition failed: UID in precondition");

    await expect(provider.destroySandbox(TEAM, USER, { retainVolume: false })).rejects.toThrow(
      /replaced/,
    );
    expect(kube.calls.filter((c) => c.verb === "delete").map((c) => c.kind)).toEqual([
      "SandboxClaim",
    ]);
    expect(kube.all("Pod")).toHaveLength(1);
  });
});

describe("deleteVolume", () => {
  const OTHER = "0b0f5a52-6f0e-4c39-9a55-0d6a3c1f7e21";
  const POOL = "kaiju-sandbox-wkxb9";

  it("deletes a retained volume and tolerates a missing one", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, handle.sandboxName);
    await provider.destroySandbox(TEAM, USER, { retainVolume: true });

    await provider.deleteVolume(TEAM, USER, pvc);
    expect(kube.peek(PVC(pvc))).toBeUndefined();
    await expect(provider.deleteVolume(TEAM, USER, pvc)).resolves.toBeUndefined();
  });

  it("deletes the retained volume of a sandbox from the warm pool (KOBE-1182)", async () => {
    const { kube, provider } = setup({ poolSandboxName: POOL });
    await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, POOL);
    const kept = await provider.destroySandbox(TEAM, USER, { retainVolume: true });
    expect(kept.pvc).toBe(`workspace-${POOL}`);
    expect(kube.peek(PVC(pvc))?.metadata.ownerReferences).toBeUndefined();

    // Kept for this member of this Workspace only.
    await expect(provider.deleteVolume(TEAM, OTHER, pvc)).rejects.toThrow(/not.*belong/);
    expect(kube.peek(PVC(pvc))).toBeDefined();
    await provider.deleteVolume(TEAM, USER, pvc);
    expect(kube.peek(PVC(pvc))).toBeUndefined();
  });

  it("marks a pool volume that is not kept, so it can be deleted by name too (KOBE-1182)", async () => {
    const { kube, provider } = setup({ poolSandboxName: POOL });
    await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, POOL);
    let marked: Record<string, string> | undefined;
    const simulate = kube.afterWrite;
    kube.afterWrite = (o, fake) => {
      if (o.kind === "PersistentVolumeClaim") marked = o.metadata.annotations;
      simulate?.(o, fake);
    };
    await provider.destroySandbox(TEAM, USER, { retainVolume: false });
    expect(marked).toEqual({ [ANNOTATION_TEAM_ID]: TEAM.id, [ANNOTATION_USER_ID]: USER });
    await expect(provider.deleteVolume(TEAM, USER, pvc)).resolves.toBeUndefined();
  });

  it("counts a volume that is already gone as deleted, whatever its name (KOBE-1182)", async () => {
    const { kube, provider } = setup();
    await expect(provider.deleteVolume(TEAM, USER, `workspace-${POOL}`)).resolves.toBeUndefined();
    expect(kube.calls.some((c) => c.verb === "delete")).toBe(false);
  });

  it.each([
    ["a volume with no workspace name", "data-postgres-0", undefined],
    ["an unmarked pool volume", `workspace-${POOL}`, undefined],
    ["another member's own volume", `workspace-u-${OTHER}`, undefined],
    ["a volume marked for another member", `workspace-${POOL}`, [TEAM.id, OTHER]],
    ["a volume marked for another Workspace", `workspace-${POOL}`, [OTHER, USER]],
    ["a volume marked with the member only", `workspace-${POOL}`, [undefined, USER]],
    ["the member's own name marked for someone else", `workspace-u-${USER}`, [TEAM.id, OTHER]],
  ] as const)("refuses %s (KOBE-1182)", async (_what, name, mark) => {
    const { kube, provider } = setup();
    kube.seed({
      ...PVC(name),
      metadata: {
        name,
        namespace: NS,
        ...(mark
          ? {
              annotations: {
                ...(mark[0] ? { [ANNOTATION_TEAM_ID]: mark[0] } : {}),
                [ANNOTATION_USER_ID]: mark[1],
              },
            }
          : {}),
      },
    });
    await expect(provider.deleteVolume(TEAM, USER, name)).rejects.toThrow(/not.*belong/);
    expect(kube.peek(PVC(name))).toBeDefined();
    expect(kube.calls.some((c) => c.verb === "delete")).toBe(false);
  });

  it("never deletes a volume that replaced the checked one (KOBE-1182)", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, handle.sandboxName);
    kube.failNext("delete", "PersistentVolumeClaim", 409, 1, "Precondition failed: UID");
    await expect(provider.deleteVolume(TEAM, USER, pvc)).rejects.toThrow(/replaced/);
    expect(kube.peek(PVC(pvc))).toBeDefined();
  });

  it("does not mark a volume whose sandbox belongs to another claim (KOBE-1182)", async () => {
    const { kube, provider } = setup({ poolSandboxName: POOL });
    await provider.ensureSandbox(TEAM, USER);
    const pvc = seedVolume(kube, POOL);
    const sandbox = kube.all("Sandbox")[0];
    if (!sandbox) throw new Error("no sandbox");
    kube.seed({
      ...sandbox,
      metadata: {
        ...sandbox.metadata,
        ownerReferences: (sandbox.metadata.ownerReferences ?? []).map((o) => ({
          ...o,
          uid: crypto.randomUUID(),
        })),
      },
    });
    await provider.destroySandbox(TEAM, USER, { retainVolume: true });
    // Kept (nothing is lost), but never deleted on this member's behalf.
    expect(kube.peek(PVC(pvc))?.metadata.annotations?.[ANNOTATION_USER_ID]).toBeUndefined();
    await expect(provider.deleteVolume(TEAM, USER, pvc)).rejects.toThrow(/not.*belong/);
  });
});
