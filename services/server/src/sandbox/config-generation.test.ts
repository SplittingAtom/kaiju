import { describe, expect, it } from "vitest";
import { createFakeKube, type FakeKube } from "../testing/fake-kube.js";
import {
  OTHER_TEAM,
  SETTINGS,
  TEAM,
  gateFor,
  must,
  seedCluster,
} from "../testing/sandbox-fixtures.js";
import type { SandboxSettings } from "./config.js";
import { sandboxSettingsSchema } from "./config.js";
import { ANNOTATION_CONFIG_GENERATION, namesOf } from "./constants.js";
import {
  GUARDED_KINDS,
  GUARDED_WRITE_ATTEMPTS,
  WRITE_ONLY_KINDS,
  StaleConfigGenerationError,
  createConfigGenerationGuard,
  generationOf,
} from "./config-generation.js";
import { KubeApiError } from "./kube.js";
import type { KubeObject } from "./manifests.js";
import { createSandboxProvider } from "./provider.js";

/** KOBE-1166: a pod on an older config never puts back a team object a newer one wrote. */

const NS = "kaiju-team-finance";
const CM = "kaiju-config-generation";
const names = namesOf(SETTINGS);
const policyRef = (name = names.networkPolicy, namespace = NS) => ({
  apiVersion: "networking.k8s.io/v1",
  kind: "NetworkPolicy",
  name,
  namespace,
});
const templateRef = (namespace = NS) => ({
  apiVersion: "extensions.agents.x-k8s.io/v1beta1",
  kind: "SandboxTemplate",
  name: names.template,
  namespace,
});
const at = (generation: number): SandboxSettings => ({
  ...SETTINGS,
  configGeneration: { value: generation, configMap: CM },
});
/** The chart's ConfigMap: the generation Helm applied last. */
const setCurrent = (kube: FakeKube, generation: number | string) =>
  kube.seed({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: CM, namespace: SETTINGS.releaseNamespace },
    data: { generation: String(generation) },
  } as KubeObject);
const stampOf = (o: KubeObject | undefined) =>
  o?.metadata.annotations?.[ANNOTATION_CONFIG_GENERATION];

/** Two processes of one cluster: their settings differ (the pod's config), the cluster is shared. */
function cluster() {
  const kube = createFakeKube();
  seedCluster(kube);
  const gate = gateFor(kube);
  const processOn = (settings: SandboxSettings) =>
    createSandboxProvider({ kube, isolation: gate, settings, sleep: async () => {} });
  return { kube, gate, processOn };
}

/** The install after release `generation` converged both teams. */
async function convergedAt(generation: number, settings = at(generation)) {
  const c = cluster();
  setCurrent(c.kube, generation);
  const verified = await c.gate.require();
  const current = c.processOn(settings);
  await current.ensureTeam(TEAM, verified);
  await current.ensureTeam(OTHER_TEAM, verified);
  return { ...c, verified, current };
}

describe("config generation guard (KOBE-1166)", () => {
  it("stamps the team NetworkPolicies and SandboxTemplates with the generation that wrote them", async () => {
    const { kube } = await convergedAt(7);
    for (const name of [
      names.networkPolicy,
      names.evalNetworkPolicy,
      names.skillScanNetworkPolicy,
    ]) {
      expect(stampOf(kube.peek(policyRef(name)))).toBe("7");
    }
    expect(stampOf(kube.peek(templateRef()))).toBe("7");
  });

  it("without a generation (a config from an older chart) it writes as before, unstamped", async () => {
    const c = cluster();
    const verified = await c.gate.require();
    await c.processOn(SETTINGS).ensureTeam(TEAM, verified);
    expect(
      must(c.kube.peek(policyRef())).metadata.annotations?.[ANNOTATION_CONFIG_GENERATION],
    ).toBeUndefined();
    expect(c.kube.all("ConfigMap")).toEqual([]);
  });

  it("an old pod's pass during the rollout leaves the new policy alone, and counts the skips", async () => {
    // Release 2 withdrew the model gateway; the policy is release 2's. A pod of release 1 (gateway
    // allowed) still runs its interval pass.
    const { kube, processOn } = await convergedAt(2, { ...at(2), modelGatewayAccess: false });
    const newer = must(kube.peek(policyRef()));
    const summary = await processOn({ ...at(1), modelGatewayAccess: true }).reconcileTeams();
    expect(summary).toMatchObject({ namespaces: 2, converged: 0, failed: 0, generationSkipped: 2 });
    expect(summary.policyChanged).toEqual([]);
    const after = must(kube.peek(policyRef()));
    expect(after.spec).toEqual(newer.spec);
    expect(after.metadata.resourceVersion).toBe(newer.metadata.resourceVersion);
    expect(stampOf(after)).toBe("2");
  });

  it("the same pod with the same config writes again (the control: the skip is the guard's)", async () => {
    const { kube, processOn } = await convergedAt(2, { ...at(2), modelGatewayAccess: false });
    setCurrent(kube, 1); // as if release 1 were current
    const summary = await processOn({ ...at(1), modelGatewayAccess: true }).reconcileTeams();
    expect(summary).toMatchObject({
      converged: 2,
      generationSkipped: 0,
      policyChanged: [NS, "kaiju-team-marketing"],
    });
    expect(stampOf(kube.peek(policyRef()))).toBe("1");
  });

  it("refuses to overwrite an object a newer generation wrote, even when its ConfigMap read was early", async () => {
    // The race: the old pod checked the ConfigMap at namespace start (still its own generation);
    // then Helm moved it on and a new pod wrote the policy. The stamp sends the old pod back.
    const { kube, processOn } = await convergedAt(1);
    const old = processOn(at(1));
    const original = kube.beforeGet;
    let flipped = false;
    let gets = 0;
    kube.beforeGet = (ref, fake) => {
      original?.(ref, fake);
      const isPolicy =
        ref.kind === "NetworkPolicy" && ref.namespace === NS && ref.name === names.networkPolicy;
      // The reconcile's own read of the specs comes first; the guard's read is the second.
      if (isPolicy && ++gets === 2) {
        flipped = true;
        setCurrent(fake, 2);
        const p = must(fake.peek(policyRef()));
        fake.seed({
          ...p,
          metadata: { ...p.metadata, annotations: { [ANNOTATION_CONFIG_GENERATION]: "2" } },
          spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"] },
        });
      }
    };
    const summary = await old.reconcileTeams();
    expect(flipped).toBe(true);
    // The other namespace may have been converged before the flip (they run concurrently).
    expect(summary.generationSkipped).toBeGreaterThanOrEqual(1);
    expect(summary.failed).toBe(0);
    expect(stampOf(kube.peek(policyRef()))).toBe("2");
    expect(must(kube.peek(policyRef())).spec).toEqual({
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
    });
  });

  it("a write between its read and its apply makes the old pod read again (conditional write), then skip", async () => {
    const { kube } = await convergedAt(1);
    const guard = createConfigGenerationGuard(kube, at(1));
    const policy = must(kube.peek(policyRef()));
    let raced = false;
    const write = async (o: KubeObject) => {
      if (!raced) {
        raced = true; // a new pod's write lands first
        setCurrent(kube, 2);
        kube.seed({
          ...policy,
          metadata: { ...policy.metadata, annotations: { [ANNOTATION_CONFIG_GENERATION]: "2" } },
        });
      }
      return kube.apply(o);
    };
    const { metadata, ...rest } = policy;
    const desired = { ...rest, metadata: { name: metadata.name, namespace: NS } } as KubeObject;
    await expect(guard.apply(desired, write)).rejects.toBeInstanceOf(StaleConfigGenerationError);
    expect(stampOf(kube.peek(policyRef()))).toBe("2");
  });

  it("gives up after a bounded number of conflicting writes", async () => {
    const { kube } = await convergedAt(1);
    const guard = createConfigGenerationGuard(kube, at(1));
    const policy = must(kube.peek(policyRef()));
    let writes = 0;
    const write = async (o: KubeObject) => {
      writes++;
      kube.seed(must(kube.peek(policyRef()))); // someone bumps resourceVersion every time
      return kube.apply(o);
    };
    await expect(
      guard.apply({ ...policy, metadata: { name: policy.metadata.name, namespace: NS } }, write),
    ).rejects.toThrow(/kept changing/);
    expect(writes).toBe(GUARDED_WRITE_ATTEMPTS);
  });

  it("after a helm rollback the rolled-back generation is current again and overwrites the newer stamps", async () => {
    // Release 3 is a rollback to release 1's manifests: its pods run generation 1, the ConfigMap
    // says 1, the objects still carry release 2's stamp.
    const { kube, processOn } = await convergedAt(2, { ...at(2), modelGatewayAccess: false });
    setCurrent(kube, 1);
    const summary = await processOn({ ...at(1), modelGatewayAccess: true }).reconcileTeams();
    expect(summary).toMatchObject({ converged: 2, generationSkipped: 0 });
    expect(stampOf(kube.peek(policyRef()))).toBe("1");
    // ...and a pod of release 2 still draining cannot take it back.
    const late = await processOn({ ...at(2), modelGatewayAccess: false }).reconcileTeams();
    expect(late).toMatchObject({ converged: 0, generationSkipped: 2 });
    expect(stampOf(kube.peek(policyRef()))).toBe("1");
  });

  it("a reinstall (revision 1 again) converges namespaces stamped by the previous install", async () => {
    const { kube, processOn } = await convergedAt(41);
    setCurrent(kube, 1);
    const summary = await processOn(at(1)).reconcileTeams();
    expect(summary).toMatchObject({ converged: 2, generationSkipped: 0 });
    expect(stampOf(kube.peek(policyRef()))).toBe("1");
  });

  it("the first rollout from a chart without stamps converges and stamps everything", async () => {
    const { kube, processOn } = await convergedAt(1, SETTINGS); // written unstamped
    expect(stampOf(kube.peek(policyRef()))).toBeUndefined();
    setCurrent(kube, 5);
    const summary = await processOn({ ...at(5), modelGatewayAccess: true }).reconcileTeams();
    expect(summary).toMatchObject({
      converged: 2,
      generationSkipped: 0,
      policyChanged: [NS, "kaiju-team-marketing"],
    });
    expect(stampOf(kube.peek(policyRef()))).toBe("5");
    expect(stampOf(kube.peek(templateRef()))).toBe("5");
  });

  it("a stale process writes nothing in a namespace, not even its quota or namespace labels", async () => {
    const { kube, processOn } = await convergedAt(2);
    kube.calls.length = 0;
    await processOn({ ...at(1), teamQuota: { "requests.cpu": "99" } }).reconcileTeams();
    expect(
      kube.calls.filter(
        (c) => c.verb === "apply" || (c.verb === "create" && c.name !== "kaiju-admission-probe"),
      ),
    ).toEqual([]);
  });

  it("a stale process still serves sandbox setup in a namespace that is set up, without writing", async () => {
    const { kube, processOn, verified } = await convergedAt(2);
    kube.calls.length = 0;
    await expect(processOn(at(1)).ensureTeam(TEAM, verified)).resolves.toBe(NS);
    expect(kube.calls.filter((c) => c.verb === "apply")).toEqual([]);
  });

  it("a stale process does not set up a new team's namespace: the member is asked to retry", async () => {
    const c = cluster();
    setCurrent(c.kube, 2);
    const verified = await c.gate.require();
    await expect(c.processOn(at(1)).ensureTeam(TEAM, verified)).rejects.toThrow(/being upgraded/);
    expect(c.kube.peek({ apiVersion: "v1", kind: "Namespace", name: NS })).toBeUndefined();
    // Not cached: once current, the same process sets it up.
    setCurrent(c.kube, 1);
    await expect(c.processOn(at(1)).ensureTeam(TEAM, verified)).resolves.toBe(NS);
  });

  it("fails the namespace (never writes) when the ConfigMap is malformed", async () => {
    const { kube, processOn } = await convergedAt(1);
    setCurrent(kube, "not-a-number");
    const summary = await processOn(at(1)).reconcileTeams();
    expect(summary).toMatchObject({ converged: 0, failed: 2, generationSkipped: 0 });
  });

  it("treats a missing ConfigMap (a rollback to a chart without it) as not current: no writes, setup as is", async () => {
    const { kube, processOn, verified } = await convergedAt(2);
    await kube.delete({
      apiVersion: "v1",
      kind: "ConfigMap",
      name: CM,
      namespace: SETTINGS.releaseNamespace,
    });
    kube.calls.length = 0;
    const summary = await processOn(at(2)).reconcileTeams();
    expect(summary).toMatchObject({ converged: 0, failed: 0, generationSkipped: 2 });
    await expect(processOn(at(2)).ensureTeam(TEAM, verified)).resolves.toBe(NS);
    expect(
      kube.calls.filter(
        (c) => c.verb === "apply" || (c.verb === "create" && c.name !== "kaiju-admission-probe"),
      ),
    ).toEqual([]);
  });

  it("creates an absent object only if still absent: a newer pod's create in between is never overwritten", async () => {
    const { kube } = await convergedAt(1);
    await kube.delete(policyRef());
    let raced = false;
    const racing = {
      ...kube,
      create: async (o: KubeObject, opts?: { readonly dryRun?: boolean }) => {
        if (!raced && o.kind === "NetworkPolicy") {
          raced = true; // Helm flips the ConfigMap and a new pod creates the policy first
          setCurrent(kube, 2);
          kube.seed({
            ...o,
            metadata: { ...o.metadata, annotations: { [ANNOTATION_CONFIG_GENERATION]: "2" } },
            spec: { podSelector: {}, policyTypes: ["Ingress", "Egress"] },
          });
        }
        return kube.create(o, opts);
      },
    };
    const guard = createConfigGenerationGuard(racing, at(1));
    const desired = {
      apiVersion: "networking.k8s.io/v1",
      kind: "NetworkPolicy",
      metadata: { name: names.networkPolicy, namespace: NS },
      spec: { podSelector: {}, policyTypes: ["Ingress"] },
    } as KubeObject;
    await expect(guard.apply(desired)).rejects.toBeInstanceOf(StaleConfigGenerationError);
    expect(raced).toBe(true);
    const after = must(kube.peek(policyRef()));
    expect(stampOf(after)).toBe("2");
    expect(after.spec).toEqual({ podSelector: {}, policyTypes: ["Ingress", "Egress"] });
  });

  it("stamps every object it writes in a team namespace, the namespace too", async () => {
    const { kube } = await convergedAt(7);
    const written = kube
      .all()
      .filter(
        (o) => o.metadata.namespace === NS || (o.kind === "Namespace" && o.metadata.name === NS),
      );
    expect(written.length).toBeGreaterThan(8);
    for (const o of written) expect(stampOf(o), `${o.kind} ${o.metadata.name}`).toBe("7");
  });

  it("writes only kinds whose RBAC the chart grants for the guard (read-before-write or write-only)", async () => {
    const { kube } = await convergedAt(7);
    const known = new Set([...GUARDED_KINDS.map((k) => k.kind), ...WRITE_ONLY_KINDS]);
    const kinds = new Set(
      kube.calls
        .filter((c) => c.verb === "apply" || c.verb === "create")
        .map((c) => c.kind as string),
    );
    for (const kind of kinds) expect(known.has(kind), kind).toBe(true);
  });

  it("names the object when its read before the write fails, and keeps the status (403 retry)", async () => {
    const { kube } = await convergedAt(1);
    const guard = createConfigGenerationGuard(kube, at(1));
    kube.failNext("get", "LimitRange", 403, 1, "limitranges is forbidden");
    const err = await guard
      .apply({
        apiVersion: "v1",
        kind: "LimitRange",
        metadata: { name: "x", namespace: NS },
      } as KubeObject)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(KubeApiError);
    expect((err as KubeApiError).status).toBe(403);
    expect((err as Error).message).toMatch(
      /config generation guard could not read LimitRange kaiju-team-finance\/x before writing it: limitranges is forbidden/,
    );
  });

  it("never reads a Secret: it checks the generation right before writing the pull Secret copy", async () => {
    const { kube } = await convergedAt(1);
    const guard = createConfigGenerationGuard(kube, at(1));
    const secret = {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "ghcr-pull", namespace: NS },
      type: "kubernetes.io/dockerconfigjson",
    } as KubeObject;
    kube.calls.length = 0;
    await guard.apply(secret);
    expect(kube.calls.filter((c) => c.kind === "Secret").map((c) => c.verb)).toEqual(["apply"]);
    expect(
      stampOf(kube.peek({ apiVersion: "v1", kind: "Secret", name: "ghcr-pull", namespace: NS })),
    ).toBe("1");
    setCurrent(kube, 2);
    await expect(guard.apply(secret)).rejects.toBeInstanceOf(StaleConfigGenerationError);
  });

  it("guards every kind, not only policies: a newer quota written mid-pass is not put back", async () => {
    const { kube, processOn } = await convergedAt(1);
    const quotaRef = {
      apiVersion: "v1",
      kind: "ResourceQuota",
      name: "kaiju-team-quota",
      namespace: NS,
    };
    const original = kube.beforeGet;
    let flipped = false;
    kube.beforeGet = (ref, fake) => {
      original?.(ref, fake);
      if (
        !flipped &&
        ref.kind === "ResourceQuota" &&
        ref.namespace === NS &&
        ref.name === quotaRef.name
      ) {
        flipped = true;
        setCurrent(fake, 2);
        const q = must(fake.peek(quotaRef));
        fake.seed({
          ...q,
          metadata: { ...q.metadata, annotations: { [ANNOTATION_CONFIG_GENERATION]: "2" } },
          spec: { hard: { pods: "1" } },
        });
      }
    };
    const summary = await processOn({ ...at(1), teamQuota: { pods: "99" } }).reconcileTeams();
    expect(flipped).toBe(true);
    expect(summary.generationSkipped).toBeGreaterThanOrEqual(1);
    expect(must(kube.peek(quotaRef)).spec).toEqual({ hard: { pods: "1" } });
  });

  it("reads the ConfigMap's generation strictly", () => {
    const cm = (generation: unknown) => ({ data: { generation } }) as unknown as KubeObject;
    expect(generationOf(cm("12"))).toBe(12);
    for (const bad of ["0", "-1", "1.5", " 3", "03", "", 7, "99999999999"]) {
      expect(generationOf(cm(bad))).toBeUndefined();
    }
    expect(generationOf(undefined)).toBeUndefined();
  });

  it("the settings accept the chart's configGeneration and refuse a bad one", () => {
    const base = sandboxSettingsSchema.parse(SETTINGS);
    expect(
      sandboxSettingsSchema.parse({ ...base, configGeneration: { value: 3, configMap: CM } })
        .configGeneration,
    ).toEqual({
      value: 3,
      configMap: CM,
    });
    expect(() =>
      sandboxSettingsSchema.parse({ ...base, configGeneration: { value: 0, configMap: CM } }),
    ).toThrow();
    expect(() =>
      sandboxSettingsSchema.parse({
        ...base,
        configGeneration: { value: 3, configMap: "Bad_Name" },
      }),
    ).toThrow();
  });
});
