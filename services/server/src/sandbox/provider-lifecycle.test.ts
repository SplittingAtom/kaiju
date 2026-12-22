import { AUDIT_EVENTS } from "@kaiju/db";
import { describe, expect, it, vi } from "vitest";
import { IsolationRuntimeMissingError, type IsolationGate } from "../isolation/gate.js";
import { createFakeKube, simulateAgentSandbox, type FakeKube } from "../testing/fake-kube.js";
import { SETTINGS, TEAM, USER, gateFor, must, seedCluster } from "../testing/sandbox-fixtures.js";
import type { SandboxSettings } from "./config.js";
import {
  createSandboxProvider,
  type SandboxAuditEvent,
  type SandboxProviderOptions,
} from "./provider.js";

/** Hibernate and wake (KOBE-25, spec D14) against the fake cluster + agent-sandbox simulation. */
const NS = "kaiju-team-finance";

function setup(
  opts: {
    controller?: Parameters<typeof simulateAgentSandbox>[1];
    gate?: Pick<IsolationGate, "require">;
    provider?: Partial<SandboxProviderOptions>;
  } = {},
) {
  const kube = createFakeKube();
  seedCluster(kube);
  simulateAgentSandbox(kube, opts.controller ?? {});
  const gate = opts.gate ?? gateFor(kube);
  const audits: SandboxAuditEvent[] = [];
  const make = (settings: SandboxSettings = SETTINGS) =>
    createSandboxProvider({
      kube,
      isolation: gate,
      settings,
      sleep: async () => kube.finishTermination?.(),
      audit: (e) => void audits.push(e),
      ...opts.provider,
    });
  return { kube, gate, audits, provider: make(), make };
}

const sandboxOf = (kube: FakeKube, name: string) =>
  must(kube.peek({ apiVersion: "agents.x-k8s.io/v1beta1", kind: "Sandbox", name, namespace: NS }));
const podOf = (kube: FakeKube, name: string) =>
  kube.peek({ apiVersion: "v1", kind: "Pod", name, namespace: NS });
const mode = (kube: FakeKube, name: string) =>
  (sandboxOf(kube, name).spec as { operatingMode: string }).operatingMode;
const podSpec = (kube: FakeKube, name: string) =>
  (sandboxOf(kube, name).spec as { podTemplate: { spec: Record<string, unknown> } }).podTemplate
    .spec;

describe("hibernateSandbox (D14)", () => {
  it("suspends the Sandbox: its pod goes, the claim (and with it the volume) stays", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    await expect(provider.hibernateSandbox(TEAM, USER, handle.sandboxId)).resolves.toBe(
      "suspended",
    );
    expect(mode(kube, handle.sandboxName)).toBe("Suspended");
    expect(podOf(kube, handle.sandboxName)).toBeUndefined();
    expect(kube.all("SandboxClaim")).toHaveLength(1);
    await expect(provider.ensureSandbox(TEAM, USER)).resolves.toMatchObject({
      state: "suspended",
    });
  });

  it("is idempotent and never touches another sandbox", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    await provider.hibernateSandbox(TEAM, USER, handle.sandboxId);
    await expect(provider.hibernateSandbox(TEAM, USER, handle.sandboxId)).resolves.toBe(
      "already_suspended",
    );
    // A stale sandbox id (the claim was recreated since) names nothing.
    await expect(
      provider.hibernateSandbox(TEAM, USER, "9f9f9f9f-9f9f-4f9f-8f9f-9f9f9f9f9f9f"),
    ).resolves.toBe("not_found");
    expect(kube.calls.filter((c) => c.verb === "patch")).toHaveLength(1);
  });

  it("needs no isolation check (stopping a pod is always safe)", async () => {
    const require = vi.fn(async () => {
      throw new IsolationRuntimeMissingError("gone");
    });
    const { kube, provider: creator } = setup();
    const handle = await creator.ensureSandbox(TEAM, USER);
    const provider = createSandboxProvider({
      kube,
      isolation: { require },
      settings: SETTINGS,
      sleep: async () => {},
    });
    await expect(provider.hibernateSandbox(TEAM, USER, handle.sandboxId)).resolves.toBe(
      "suspended",
    );
    expect(require).not.toHaveBeenCalled();
  });

  it("re-reads and retries when the Sandbox changed under it (409)", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    kube.failNext("patch", "Sandbox", 409);
    await expect(provider.hibernateSandbox(TEAM, USER, handle.sandboxId)).resolves.toBe(
      "suspended",
    );
  });
});

describe("ensureSandbox on a hibernated sandbox (no wake)", () => {
  it("never deletes a suspended sandbox for a stale template RuntimeClass (its volume would go)", async () => {
    const { kube, provider } = setup();
    const handle = await provider.ensureSandbox(TEAM, USER);
    await provider.hibernateSandbox(TEAM, USER, handle.sandboxId);
    const sandbox = sandboxOf(kube, handle.sandboxName);
    kube.seed({
      ...sandbox,
      spec: {
        ...(sandbox.spec as object),
        podTemplate: {
          spec: { ...podSpec(kube, handle.sandboxName), runtimeClassName: "old-gvisor" },
        },
      },
    });
    await expect(provider.ensureSandbox(TEAM, USER)).resolves.toMatchObject({
      state: "suspended",
    });
    expect(kube.all("SandboxClaim")).toHaveLength(1);
    expect(kube.calls.filter((c) => c.verb === "delete" && c.kind === "SandboxClaim")).toEqual([]);
    // Waking replaces the stale template with a verified one instead.
    await expect(provider.wakeSandbox(TEAM, USER)).resolves.toMatchObject({ resumed: true });
    expect(podSpec(kube, handle.sandboxName).runtimeClassName).toBe("gvisor");
  });
});

describe("wakeSandbox (D14, KOBE-9)", () => {
  async function hibernated(opts: Parameters<typeof setup>[0] = {}) {
    const ctx = setup(opts);
    const handle = await ctx.provider.ensureSandbox(TEAM, USER);
    await ctx.provider.hibernateSandbox(TEAM, USER, handle.sandboxId);
    ctx.kube.calls.length = 0;
    return { ...ctx, handle };
  }

  it("resumes a hibernated sandbox and returns its new pod", async () => {
    const { kube, provider, handle, audits } = await hibernated();
    const woken = await provider.wakeSandbox(TEAM, USER);
    expect(woken).toMatchObject({
      resumed: true,
      handle: { sandboxId: handle.sandboxId, state: "running", podName: handle.sandboxName },
    });
    expect(mode(kube, handle.sandboxName)).toBe("Running");
    expect(podOf(kube, handle.sandboxName)?.spec).toMatchObject({ runtimeClassName: "gvisor" });
    expect(audits.filter((a) => a.action === "sandbox.woken")).toEqual([
      {
        action: "sandbox.woken",
        teamId: TEAM.id,
        target: { sandboxId: handle.sandboxId, userId: USER },
      },
    ]);
    expect(
      AUDIT_EVENTS["sandbox.woken"].target.parse(
        must(audits.find((a) => a.action === "sandbox.woken")).target,
      ),
    ).toBeTruthy();
  });

  it("calls isolation.require() before the resume patch", async () => {
    const order: string[] = [];
    const ctx = await hibernated();
    const require = vi.fn(async () => {
      order.push("require");
      return ctx.gate.require();
    });
    const provider = createSandboxProvider({
      kube: ctx.kube,
      isolation: { require },
      settings: SETTINGS,
      sleep: async () => {},
    });
    const patch = ctx.kube.patch.bind(ctx.kube);
    ctx.kube.patch = async (...args) => {
      order.push("patch");
      return patch(...args);
    };
    await provider.wakeSandbox(TEAM, USER);
    expect(order.slice(0, 2)).toEqual(["require", "patch"]);
  });

  it("creates nothing and leaves the sandbox hibernated when isolation is missing", async () => {
    const ctx = await hibernated();
    const provider = createSandboxProvider({
      kube: ctx.kube,
      isolation: {
        require: async () => {
          throw new IsolationRuntimeMissingError("no gVisor");
        },
      },
      settings: SETTINGS,
      sleep: async () => {},
    });
    await expect(provider.wakeSandbox(TEAM, USER)).rejects.toBeInstanceOf(
      IsolationRuntimeMissingError,
    );
    expect(mode(ctx.kube, ctx.handle.sandboxName)).toBe("Suspended");
    expect(ctx.kube.calls.filter((c) => c.verb === "patch")).toEqual([]);
  });

  it("re-applies the pod template from the current settings (image, Service IPs), dropping stale fields", async () => {
    const ctx = await hibernated();
    const name = ctx.handle.sandboxName;
    // The stored template predates an upgrade: an old image, an old ClusterIP and a stale field.
    ctx.kube.seed({
      ...sandboxOf(ctx.kube, name),
      spec: {
        ...(sandboxOf(ctx.kube, name).spec as object),
        podTemplate: {
          ...(sandboxOf(ctx.kube, name).spec as { podTemplate: object }).podTemplate,
          spec: { ...podSpec(ctx.kube, name), staleField: true },
        },
      },
    });
    ctx.kube.seed({
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "kaiju-server", namespace: "kaiju" },
      spec: { clusterIP: "10.43.9.9" },
    });
    const upgraded = ctx.make({ ...SETTINGS, image: "ghcr.io/splittingatom/kaiju-sandbox:0.2.0" });
    await upgraded.wakeSandbox(TEAM, USER);
    const spec = podSpec(ctx.kube, name) as {
      containers: { image: string }[];
      hostAliases: { ip: string; hostnames: string[] }[];
      staleField?: unknown;
    };
    expect(spec.containers[0]?.image).toBe("ghcr.io/splittingatom/kaiju-sandbox:0.2.0");
    expect(spec.hostAliases).toContainEqual({
      ip: "10.43.9.9",
      hostnames: ["server.kaiju.internal"],
    });
    expect(spec.staleField).toBeUndefined();
    expect(podOf(ctx.kube, name)?.spec).toMatchObject({
      containers: [{ image: "ghcr.io/splittingatom/kaiju-sandbox:0.2.0" }],
    });
  });

  it("deletes the sandbox when its resumed pod is not under the verified runtime", async () => {
    let wakes = 0;
    const ctx = await hibernated({
      controller: { podRuntimeClass: (c) => (wakes > 0 ? "runc" : c) },
    });
    wakes += 1;
    await expect(ctx.provider.wakeSandbox(TEAM, USER)).rejects.toBeInstanceOf(
      IsolationRuntimeMissingError,
    );
    expect(ctx.kube.all("SandboxClaim")).toHaveLength(0);
    // The resume itself happened (audited), then the unverified pod was destroyed (audited).
    expect(ctx.audits.map((a) => a.action)).toEqual(
      expect.arrayContaining(["sandbox.woken", "sandbox.destroyed"]),
    );
    const destroyed = ctx.audits.find((a) => a.action === "sandbox.destroyed");
    expect(destroyed).toMatchObject({ target: { reason: "isolation_mismatch" } });
    expect(AUDIT_EVENTS["sandbox.destroyed"].target.parse(must(destroyed).target)).toBeTruthy();
  });

  it("waits for the old pod to finish terminating before returning the new one", async () => {
    const ctx = setup({ controller: { slowPodTermination: true } });
    const handle = await ctx.provider.ensureSandbox(TEAM, USER);
    await ctx.provider.hibernateSandbox(TEAM, USER, handle.sandboxId);
    const old = must(podOf(ctx.kube, handle.sandboxName));
    expect(old.metadata.deletionTimestamp).toBeDefined();
    const woken = await ctx.provider.wakeSandbox(TEAM, USER);
    const pod = must(podOf(ctx.kube, handle.sandboxName));
    expect(pod.metadata.deletionTimestamp).toBeUndefined();
    expect(pod.metadata.uid).not.toBe(old.metadata.uid);
    expect(woken.handle.state).toBe("running");
  });

  it("does nothing to a running sandbox", async () => {
    const { kube, provider } = setup();
    await provider.ensureSandbox(TEAM, USER);
    kube.calls.length = 0;
    await expect(provider.wakeSandbox(TEAM, USER)).resolves.toMatchObject({
      resumed: false,
      handle: { state: "running" },
    });
    expect(kube.calls.filter((c) => c.verb === "patch")).toEqual([]);
  });

  it("creates the first sandbox when there is none", async () => {
    const { kube, provider } = setup();
    await expect(provider.wakeSandbox(TEAM, USER)).resolves.toMatchObject({
      resumed: false,
      handle: { state: "running" },
    });
    expect(kube.all("SandboxClaim")).toHaveLength(1);
  });

  it("two replicas waking at once resume it once (optimistic concurrency)", async () => {
    const ctx = await hibernated();
    const other = ctx.make();
    const [a, b] = await Promise.all([
      ctx.provider.wakeSandbox(TEAM, USER),
      other.wakeSandbox(TEAM, USER),
    ]);
    expect(a.handle.podName).toBe(b.handle.podName);
    expect(mode(ctx.kube, ctx.handle.sandboxName)).toBe("Running");
    const patches = ctx.kube.calls.filter((c) => c.verb === "patch");
    expect(patches.length).toBeGreaterThanOrEqual(1);
    expect([a.resumed, b.resumed]).toContain(true);
  });

  it("a resume that loses the race to another writer re-reads and does not patch again", async () => {
    const ctx = await hibernated();
    const name = ctx.handle.sandboxName;
    const patch = ctx.kube.patch.bind(ctx.kube);
    let raced = false;
    const patched: string[] = [];
    ctx.kube.patch = async (ref, body, options) => {
      if (!raced) {
        raced = true;
        // Another replica resumes it between our read and our patch: ours carries a stale version.
        await ctx.make().wakeSandbox(TEAM, USER);
      }
      patched.push(options?.resourceVersion ?? "none");
      return patch(ref, body, options);
    };
    const woken = await ctx.provider.wakeSandbox(TEAM, USER);
    expect(woken.handle.state).toBe("running");
    expect(mode(ctx.kube, name)).toBe("Running");
    // The other replica's patch, then ours (refused with 409); after re-reading: Running, no patch.
    expect(patched).toHaveLength(2);
  });
});

describe("wakeSandbox on an ended pod (KOBE-636)", () => {
  /** What the kubelet left on gate1 2026-11-12: the home emptyDir over its 1 GiB sizeLimit. */
  const EVICTED = {
    phase: "Failed",
    reason: "Evicted",
    message: 'Usage of EmptyDir volume "home" exceeds the limit "1Gi". ',
    containerStatuses: [{ state: { terminated: { exitCode: 137, reason: "Error" } } }],
  };

  async function evicted(controller: Parameters<typeof simulateAgentSandbox>[1] = {}) {
    const ctx = setup({ controller: { replaceDeletedPods: true, ...controller } });
    const handle = await ctx.provider.ensureSandbox(TEAM, USER);
    const old = must(podOf(ctx.kube, handle.sandboxName));
    ctx.kube.seed({ ...old, status: EVICTED });
    ctx.kube.calls.length = 0;
    return { ...ctx, handle, old };
  }

  it("deletes the Failed pod once so the controller starts a new one, and says why", async () => {
    const ctx = await evicted();
    const woken = await ctx.provider.wakeSandbox(TEAM, USER);
    const pod = must(podOf(ctx.kube, ctx.handle.sandboxName));
    expect(pod.metadata.uid).not.toBe(ctx.old.metadata.uid);
    expect(woken).toMatchObject({
      resumed: false,
      handle: { state: "running", podName: ctx.handle.sandboxName },
      replaced: {
        cause: "out_of_space",
        reason: "Evicted",
        message: 'Usage of EmptyDir volume "home" exceeds the limit "1Gi".',
      },
    });
    const deletes = ctx.kube.calls.filter((c) => c.verb === "delete");
    expect(deletes).toEqual([
      expect.objectContaining({ kind: "Pod", name: ctx.handle.sandboxName, namespace: NS }),
    ]);
    // Only the pod: the claim, the Sandbox and with them the workspace volume stay.
    expect(ctx.kube.all("SandboxClaim")).toHaveLength(1);
    expect(mode(ctx.kube, ctx.handle.sandboxName)).toBe("Running");
  });

  it("audits the restart for the team with the cause, never the kubelet's text", async () => {
    const ctx = await evicted();
    await ctx.provider.wakeSandbox(TEAM, USER);
    const restarted = ctx.audits.find((a) => a.action === "sandbox.restarted");
    expect(restarted).toEqual({
      action: "sandbox.restarted",
      teamId: TEAM.id,
      target: {
        sandboxId: ctx.handle.sandboxId,
        userId: USER,
        cause: "out_of_space",
        podReason: "Evicted",
      },
    });
    expect(AUDIT_EVENTS["sandbox.restarted"].target.parse(must(restarted).target)).toBeTruthy();
  });

  it("checks isolation before replacing (the new pod is verified like any other)", async () => {
    const ctx = await evicted();
    const require = vi.fn(async () => {
      throw new IsolationRuntimeMissingError("no gVisor");
    });
    const gated = createSandboxProvider({
      kube: ctx.kube,
      isolation: { require },
      settings: SETTINGS,
      sleep: async () => {},
    });
    await expect(gated.wakeSandbox(TEAM, USER)).rejects.toBeInstanceOf(
      IsolationRuntimeMissingError,
    );
    expect(ctx.kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
  });

  it("replaces at most once per wake: a new pod that fails at once is returned as it is", async () => {
    const ctx = await evicted();
    const afterDelete = ctx.kube.afterDelete;
    ctx.kube.afterDelete = (object, fake) => {
      afterDelete?.(object, fake);
      const fresh = podOf(ctx.kube, ctx.handle.sandboxName);
      if (fresh) ctx.kube.seed({ ...fresh, status: EVICTED });
    };
    const woken = await ctx.provider.wakeSandbox(TEAM, USER);
    expect(woken.replaced?.cause).toBe("out_of_space");
    expect(ctx.kube.calls.filter((c) => c.verb === "delete")).toHaveLength(1);
  });

  it("never replaces a live pod, nor touches an ended pod outside a wake", async () => {
    const live = setup();
    await live.provider.ensureSandbox(TEAM, USER);
    live.kube.calls.length = 0;
    await expect(live.provider.wakeSandbox(TEAM, USER)).resolves.not.toHaveProperty("replaced");
    expect(live.kube.calls.filter((c) => c.verb === "delete")).toEqual([]);

    const ctx = await evicted();
    await ctx.provider.ensureSandbox(TEAM, USER);
    expect(ctx.kube.calls.filter((c) => c.verb === "delete")).toEqual([]);
  });
});

describe("a wake right after a reclaim (KOBE-733)", () => {
  it("waits for the old workspace volume of the same name to finish terminating", async () => {
    const pvc = { apiVersion: "v1", kind: "PersistentVolumeClaim", namespace: NS };
    const name = `workspace-u-${USER}`;
    let waits = 0;
    const { kube, provider } = setup({
      provider: {
        sleep: async () => {
          waits += 1;
          if (waits === 2) await kube.delete({ ...pvc, name });
          kube.finishTermination?.();
        },
      },
    });
    kube.seed({
      ...pvc,
      metadata: { name, namespace: NS, deletionTimestamp: "2026-11-21T10:00:00Z" },
    } as never);
    const handle = await provider.ensureSandbox(TEAM, USER);
    expect(handle.claimName).toBe(`u-${USER}`);
    // The claim was created only once the terminating volume was gone.
    expect(waits).toBeGreaterThanOrEqual(2);
    const created = kube.calls.findIndex((c) => c.verb === "create" && c.kind === "SandboxClaim");
    const removed = kube.calls.findIndex(
      (c) => c.verb === "delete" && c.kind === "PersistentVolumeClaim",
    );
    expect(removed).toBeGreaterThanOrEqual(0);
    expect(created).toBeGreaterThan(removed);
  });
});

describe("a wake meeting a volume that never finishes terminating (KOBE-733)", () => {
  it("fails the wake with a clear retryable error instead of creating the claim", async () => {
    const pvc = { apiVersion: "v1", kind: "PersistentVolumeClaim", namespace: NS };
    const name = `workspace-u-${USER}`;
    let clock = 0;
    const { kube, provider } = setup({
      provider: {
        now: () => clock,
        sleep: async () => {
          clock += 5_000;
        },
      },
    });
    kube.seed({
      ...pvc,
      metadata: { name, namespace: NS, deletionTimestamp: "2026-11-21T10:00:00Z" },
    } as never);
    await expect(provider.ensureSandbox(TEAM, USER)).rejects.toThrow(/still being deleted; retry/);
    expect(kube.calls.some((c) => c.verb === "create" && c.kind === "SandboxClaim")).toBe(false);
  });
});

describe("wakeSandbox on a pod crash-looping on an old image (KOBE-904)", () => {
  /** The server refused its Pi (`unsupported_version`): the agent exits 1 and the kubelet restarts it. */
  const CRASH_LOOP = {
    phase: "Running",
    containerStatuses: [
      {
        name: "agent",
        ready: false,
        restartCount: 4,
        state: { waiting: { reason: "CrashLoopBackOff" } },
        lastState: { terminated: { exitCode: 1, reason: "Error" } },
      },
    ],
  };
  const NEW_IMAGE = "ghcr.io/splittingatom/kaiju-sandbox:0.2.0";

  async function crashLooping() {
    const ctx = setup({ controller: { replaceDeletedPods: true } });
    const handle = await ctx.provider.ensureSandbox(TEAM, USER);
    const old = must(podOf(ctx.kube, handle.sandboxName));
    ctx.kube.seed({ ...old, status: CRASH_LOOP });
    ctx.kube.calls.length = 0;
    return { ...ctx, handle, old };
  }

  it("moves the Sandbox to the current template and replaces the pod; the volume stays", async () => {
    const ctx = await crashLooping();
    const upgraded = ctx.make({ ...SETTINGS, image: NEW_IMAGE });
    const woken = await upgraded.wakeSandbox(TEAM, USER);
    const name = ctx.handle.sandboxName;
    const spec = podSpec(ctx.kube, name) as { containers: { image: string }[] };
    expect(spec.containers[0]?.image).toBe(NEW_IMAGE);
    const pod = must(podOf(ctx.kube, name));
    expect(pod.metadata.uid).not.toBe(ctx.old.metadata.uid);
    expect(pod.spec).toMatchObject({ containers: [{ image: NEW_IMAGE }] });
    expect(woken).toMatchObject({
      resumed: false,
      handle: { state: "running" },
      replaced: { phase: "Running", cause: "stopped", reason: "CrashLoopBackOff" },
    });
    expect(ctx.kube.calls.filter((c) => c.verb === "delete")).toEqual([
      expect.objectContaining({ kind: "Pod", name, namespace: NS }),
    ]);
    expect(ctx.kube.all("SandboxClaim")).toHaveLength(1);
    expect(mode(ctx.kube, name)).toBe("Running");
    expect(ctx.audits.find((a) => a.action === "sandbox.restarted")).toEqual({
      action: "sandbox.restarted",
      teamId: TEAM.id,
      target: {
        sandboxId: ctx.handle.sandboxId,
        userId: USER,
        cause: "stopped",
        podReason: "CrashLoopBackOff",
      },
    });
  });

  it("never replaces a crash-looping pod on the current image, nor outside a wake", async () => {
    const ctx = await crashLooping();
    await expect(ctx.provider.wakeSandbox(TEAM, USER)).resolves.not.toHaveProperty("replaced");
    const upgraded = ctx.make({ ...SETTINGS, image: NEW_IMAGE });
    await upgraded.ensureSandbox(TEAM, USER);
    expect(ctx.kube.calls.filter((c) => c.verb === "delete" || c.verb === "patch")).toEqual([]);
  });

  it("never replaces a healthy pod on an old image (a previous Pi minor is still accepted)", async () => {
    const ctx = setup();
    await ctx.provider.ensureSandbox(TEAM, USER);
    ctx.kube.calls.length = 0;
    const upgraded = ctx.make({ ...SETTINGS, image: NEW_IMAGE });
    await expect(upgraded.wakeSandbox(TEAM, USER)).resolves.not.toHaveProperty("replaced");
    expect(ctx.kube.calls.filter((c) => c.verb === "delete" || c.verb === "patch")).toEqual([]);
  });
});
