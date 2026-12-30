import { SESSION_TOKEN_AUDIENCES, type SessionTokenAudience } from "@kaiju/protocol";
import {
  loadSigningKey,
  loadVerifyKeys,
  mergeVerifyKeys,
  signingKeyEnvName,
  verifyKeyEnvName,
  verifyKeysOf,
  type SessionSigningKey,
  type SessionVerifyKeys,
} from "@kaiju/session-token";
import { z } from "zod";
import { KAIJU_ENDPOINTS, TEAM_NAMESPACE_PREFIXES, type KaijuEndpoint } from "./constants.js";

/**
 * Sandbox provider configuration (spec D11, D12). The chart renders it into KAIJU_SANDBOX_CONFIG
 * (JSON, from the `sandbox` values), the per-audience Ed25519 private keys of the session tokens
 * into KAIJU_SESSION_SIGNING_KEY_* (from the generated Secret) and their public keys into
 * KAIJU_SESSION_VERIFY_KEY_* (KOBE-513). Validated at startup; invalid config fails fast.
 */

/** KOBE-733: dormant-volume reclaim ships off; 30 days once an install turns it on. */
export const RECLAIM_DEFAULTS = { enabled: false, dormantDays: 30 };

/** KOBE-739: lost-volume detection on; a node must stay down 30 minutes before a rebuild. */
export const VOLUME_LOSS_DEFAULTS = { detection: true, graceMinutes: 30 };

/** D14: idle time before hibernation, team range 5–60 minutes. */
export const IDLE_MINUTES_MIN = 5;
export const IDLE_MINUTES_MAX = 60;

const quantity = z
  .string()
  .regex(/^\d+(\.\d+)?(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/, "must be a Kubernetes quantity (e.g. 500m, 4Gi)");
/**
 * KOBE-743: S3 accepts at most 5 GiB in one PutObject or CopyObject, and workspace sync pushes each
 * file with one PutObject (uploads copy staging to the content key with one CopyObject), so a
 * larger per-file limit would only turn into S3 errors on every push.
 */
export const S3_SINGLE_REQUEST_MAX_BYTES = 5 * 2 ** 30;
const maxFileSizeQuantity = quantity.refine(
  (q) => quantityBytes(q) <= S3_SINGLE_REQUEST_MAX_BYTES,
  "must be at most 5Gi: S3 accepts at most 5 GiB in a single PutObject/CopyObject request",
);
const dnsLabel = z
  .string()
  .max(63)
  .regex(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, "must be a DNS label");
const dnsName = z
  .string()
  .max(253)
  .regex(/^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/, "must be a DNS subdomain name");
const labelMap = z.record(
  z.string().max(253),
  z
    .string()
    .max(63)
    .regex(/^([A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?)?$/),
);
const port = z.number().int().min(1).max(65535);

const endpointSchema = z.strictObject({
  /** Service in the release namespace. */
  service: dnsLabel,
  /** Service port the sandbox connects to. */
  port,
  /** Pod port behind it (NetworkPolicy rules match pods, after Service DNAT). */
  targetPort: port,
  /** Labels selecting the backing pods. */
  podLabels: labelMap.refine((m) => Object.keys(m).length > 0, "must select pods"),
});

const resourcesSchema = z.strictObject({
  requests: z.strictObject({ cpu: quantity, memory: quantity }),
  limits: z.strictObject({ cpu: quantity, memory: quantity }),
});

/** The Orbit eval Job (KOBE-93): image from the chart, never from a request. */
export const orbitEvalSettingsSchema = z.strictObject({
  image: z.string().min(1).max(512),
  /** activeDeadlineSeconds of the Job: the longest an eval may run before it is errored. */
  deadlineSeconds: z.number().int().min(60).max(3600),
  resources: resourcesSchema,
});
export type OrbitEvalSettings = z.infer<typeof orbitEvalSettingsSchema>;

/** The optional external skill scanner Job (KOBE-341): image from the chart, never a request. */
export const skillScanSettingsSchema = z.strictObject({
  image: z.string().min(1).max(512),
  /** activeDeadlineSeconds of the Job: the longest a scan may run before it counts as failed. */
  deadlineSeconds: z.number().int().min(60).max(3600),
  resources: resourcesSchema,
});
export type SkillScanSettings = z.infer<typeof skillScanSettingsSchema>;

export const sandboxSettingsSchema = z.strictObject({
  image: z.string().min(1).max(512),
  imagePullPolicy: z.enum(["Always", "IfNotPresent", "Never"]),
  /** Copied into team namespaces for the kubelet; never mounted into sandboxes. */
  imagePullSecrets: z.array(dnsName).max(8),
  releaseNamespace: dnsLabel,
  /**
   * KOBE-751: the team namespace prefix, from `sandbox.teamNamespacePrefix` (the chart detects it
   * on upgrade). It also picks the names of the objects in team namespaces (`sandboxNames`).
   */
  teamNamespacePrefix: z.enum(TEAM_NAMESPACE_PREFIXES),
  /** The server's ServiceAccount (bound to managerClusterRole in each team namespace). */
  serverServiceAccount: dnsName,
  /**
   * KOBE-795: the scheduler's own ServiceAccount (no namespace delete), bound to
   * managerClusterRole beside the server's. Absent in a config from an older chart.
   */
  schedulerServiceAccount: dnsName.optional(),
  managerClusterRole: dnsName,
  endpoints: z.strictObject(
    Object.fromEntries(KAIJU_ENDPOINTS.map((e) => [e, endpointSchema])) as Record<
      KaijuEndpoint,
      typeof endpointSchema
    >,
  ),
  resources: resourcesSchema,
  /** Container ephemeral storage (logs, writable layers, /tmp and $HOME emptyDirs). */
  ephemeralStorage: z.strictObject({ request: quantity, limit: quantity }),
  /**
   * Whether sandboxes may reach the model gateway: the model-gateway shim (KOBE-40), which verifies
   * their session tokens and forwards inference only to Bifrost. The chart's default is on.
   */
  modelGatewayAccess: z.boolean(),
  workspace: z.strictObject({ size: quantity, storageClass: z.string().max(253) }),
  tmpSize: quantity,
  homeSize: quantity,
  teamQuota: z.record(z.string().regex(/^[a-z][a-z.-]*$/), quantity),
  warmPool: z.strictObject({ replicasPerTeam: z.number().int().min(0).max(20) }),
  /**
   * D14: an awake sandbox hibernates `idleMinutes` after its last activity (teams may set
   * `teams.settings.sandbox_idle_minutes` within 5–60). Every server replica sweeps every
   * `sweepSeconds` (jittered); the sandbox row lock keeps them from colliding.
   */
  hibernation: z
    .strictObject({
      enabled: z.boolean(),
      idleMinutes: z.number().int().min(IDLE_MINUTES_MIN).max(IDLE_MINUTES_MAX),
      sweepSeconds: z.number().int().min(10).max(3600),
      /**
       * KOBE-733: dormant-volume reclaim, off by default (owner decision). A sandbox hibernated for
       * `dormantDays` whose agent proved at shutdown that the workspace copy is complete loses its
       * claim and volume; the next wake restores from object storage (`sandbox-lifecycle/reclaim.ts`).
       */
      reclaim: z
        .strictObject({
          enabled: z.boolean(),
          dormantDays: z.number().int().min(1).max(3650),
        })
        .default(RECLAIM_DEFAULTS),
    })
    .default({ enabled: true, idleMinutes: 15, sweepSeconds: 60, reclaim: RECLAIM_DEFAULTS }),
  /**
   * KOBE-27: /workspace ↔ S3 through the server. Sandboxes push changes every
   * `pushIntervalSeconds` (and after each run, and when stopping for hibernation) and restore
   * before their first run. Limits per workspace; `maxWorkspaceSize` defaults to the volume size.
   * Needs object storage (`s3.*`); without it the endpoints are off and sandboxes skip sync.
   */
  workspaceSync: z
    .strictObject({
      enabled: z.boolean(),
      pushIntervalSeconds: z.number().int().min(5).max(3600),
      maxFileSize: maxFileSizeQuantity,
      maxWorkspaceSize: quantity.optional(),
      maxFiles: z.number().int().min(1).max(1_000_000),
      collectSeconds: z.number().int().min(60).max(86_400),
    })
    .default({
      enabled: true,
      pushIntervalSeconds: 60,
      maxFileSize: "1Gi",
      maxFiles: 100_000,
      collectSeconds: 3600,
    }),
  /**
   * KOBE-167 (docs/design/paired-tool-uid.md): run Pi's built-in tools (bash, read, write, edit,
   * ls, grep, find) in an executor under the partner uid of the thread's Pi identity, so a tool
   * cannot reach Pi's memory, the model file, or Pi's config directory. Off by default: KOBE-168
   * rolls it out per site. Takes effect in sandboxes started with this setting; a pod from an
   * older spec keeps running Pi's tools in Pi.
   */
  toolExecutor: z.strictObject({ enabled: z.boolean() }).default({ enabled: false }),
  /**
   * KOBE-739: lost workspace volumes. `detection` reads PVs and Nodes (cluster-wide RBAC, gated by
   * the same chart value); off, nothing is ever reported lost. A missing or not-Ready node must stay
   * so for `graceMinutes` by the server's own observations before the rebuild is offered.
   */
  volumeLoss: z
    .strictObject({
      detection: z.boolean(),
      graceMinutes: z.number().int().min(1).max(10080),
    })
    .default(VOLUME_LOSS_DEFAULTS),
  /**
   * KOBE-851: the console homes read sandbox and node CPU/memory from metrics.k8s.io (chart
   * `sandbox.sessionMetrics.enabled`, which also grants the reads). Off: usage is "not available".
   */
  sessionMetrics: z.strictObject({ enabled: z.boolean() }).default({ enabled: true }),
  /** Pre-publish eval gate (KOBE-93). Unset: publishing under an enabled gate fails closed. */
  orbitEval: orbitEvalSettingsSchema.optional(),
  /** The optional external skill scanner (KOBE-341). Unset: the Site setting can't turn it on. */
  skillScan: skillScanSettingsSchema.optional(),
  /**
   * Skill eval sandboxes (KOBE-325): at most `maxConcurrentPerTeam` per team (the Site setting
   * may lower it). Each team gets a quota of that many sandbox pods for them, added to
   * `teamQuota`, so evals never take what members' sandboxes need; more evals wait their turn.
   */
  skillEval: z
    .strictObject({
      maxConcurrentPerTeam: z.number().int().min(1).max(16),
      /**
       * An eval sandbox's `/workspace` (an emptyDir on the node's disk, counted in the pod's
       * ephemeral storage: keep it below `ephemeralStorage.limit` minus /tmp and $HOME).
       */
      workspaceSize: quantity.default("2Gi"),
    })
    .default({ maxConcurrentPerTeam: 4, workspaceSize: "2Gi" }),
  /**
   * KOBE-1166: the chart's config generation (the Helm revision this config was rendered in) and
   * the ConfigMap in the release namespace that holds the generation Helm applied last. A process
   * whose generation is not that one is stale (a pod of the previous release during a rolling
   * upgrade) and does not write team objects. Absent (a config from an older chart, or outside
   * the chart): no guard, as before.
   */
  configGeneration: z
    .strictObject({ value: z.number().int().min(1), configMap: dnsName })
    .optional(),
});
export type SandboxSettings = z.infer<typeof sandboxSettingsSchema>;

const QUANTITY_FACTORS: Readonly<Record<string, number>> = {
  "": 1,
  m: 0.001,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
};

/** A Kubernetes quantity (as validated by the schema) in bytes, rounded down. */
export function quantityBytes(q: string): number {
  const m = /^(\d+(?:\.\d+)?)(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/.exec(q);
  if (!m?.[1]) throw new Error(`not a quantity: ${q}`);
  return Math.floor(Number(m[1]) * (QUANTITY_FACTORS[m[2] ?? ""] ?? 1));
}

/**
 * KAIJU_SESSION_SIGNING_KEY_<AUDIENCE>: one Ed25519 private key (PKCS#8 PEM) per audience;
 * KAIJU_SESSION_VERIFY_KEY_<AUDIENCE>: its public key bundle (optional here, for rotations).
 */
export { signingKeyEnvName, verifyKeyEnvName };

/** The server's signing keys, one per audience (it is the only holder of private keys). */
export type SessionKeys = Readonly<Record<SessionTokenAudience, SessionSigningKey>>;
/** Public keys the server verifies its own tokens with: its key plus any rotation bundle. */
export type SessionVerifyKeySets = Readonly<Record<SessionTokenAudience, SessionVerifyKeys>>;

export interface SandboxConfig {
  readonly settings: SandboxSettings;
  readonly sessionKeys: SessionKeys;
  readonly sessionVerifyKeys: SessionVerifyKeySets;
}

/**
 * Returns undefined when KAIJU_SANDBOX_CONFIG is unset (the sandbox provider stays disabled and
 * agent work fails with a clear error); throws when it is set but invalid or keys are missing.
 */
export function loadSandboxSettings(
  env: Readonly<Record<string, string | undefined>>,
): SandboxSettings | undefined {
  const raw = env.KAIJU_SANDBOX_CONFIG?.trim();
  if (!raw) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new Error("Invalid configuration: KAIJU_SANDBOX_CONFIG is not valid JSON");
  }
  const parsed = sandboxSettingsSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: KAIJU_SANDBOX_CONFIG ${issues}`);
  }
  return parsed.data;
}

/** Settings and the session-token keys (the server, which signs and verifies tokens). */
export function loadSandboxConfig(
  env: Readonly<Record<string, string | undefined>>,
): SandboxConfig | undefined {
  const settings = loadSandboxSettings(env);
  if (!settings) return undefined;
  const keys: Partial<Record<SessionTokenAudience, SessionSigningKey>> = {};
  const verify: Partial<Record<SessionTokenAudience, SessionVerifyKeys>> = {};
  const problems: string[] = [];
  for (const audience of SESSION_TOKEN_AUDIENCES) {
    // Never echo values: these are private keys.
    const name = signingKeyEnvName(audience);
    const value = env[name];
    if (!value?.trim()) {
      problems.push(`${name} is required (Ed25519 private key PEM)`);
      continue;
    }
    try {
      const signing = loadSigningKey(value, name);
      keys[audience] = signing;
      // During a rotation the bundle also carries the previous public key (docs/install.md).
      const bundle = env[verifyKeyEnvName(audience)];
      verify[audience] = bundle?.trim()
        ? mergeVerifyKeys(verifyKeysOf(signing), loadVerifyKeys(bundle, verifyKeyEnvName(audience)))
        : verifyKeysOf(signing);
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  const distinct = new Set(Object.values(keys).map((k) => k.kid));
  if (problems.length === 0 && distinct.size !== SESSION_TOKEN_AUDIENCES.length) {
    problems.push("KAIJU_SESSION_SIGNING_KEY_* must all differ (one key pair per audience)");
  }
  if (problems.length > 0) throw new Error(`Invalid configuration: ${problems.join("; ")}`);
  return {
    settings,
    sessionKeys: keys as SessionKeys,
    sessionVerifyKeys: verify as SessionVerifyKeySets,
  };
}
