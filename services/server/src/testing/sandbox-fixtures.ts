import { createIsolationGate, type IsolationGate } from "../isolation/gate.js";
import type { RuntimeClassLike } from "../isolation/runtime-class.js";
import { generateSessionKeyPair, verifyKeysOf } from "@kaiju/session-token";
import type { SandboxSettings, SessionKeys, SessionVerifyKeySets } from "../sandbox/config.js";
import type { TeamRef } from "../sandbox/manifests.js";
import type { FakeKube } from "./fake-kube.js";

export const TEAM: TeamRef = { id: "0b5e8f1c-2d3a-4b5c-8d9e-0f1a2b3c4d5e", slug: "finance" };
export const OTHER_TEAM: TeamRef = {
  id: "1c6f9a2d-3e4b-4c6d-9eaf-1a2b3c4d5e6f",
  slug: "marketing",
};
export const USER = "2d7a0b3e-4f5c-4d7e-8fa0-2b3c4d5e6f70";
export const OTHER_USER = "3e8b1c4f-5a6d-4e8f-9ab1-3c4d5e6f7081";

const podLabels = (component: string) => ({
  "app.kubernetes.io/name": "kaiju",
  "app.kubernetes.io/instance": "kaiju",
  "app.kubernetes.io/component": component,
});

export const SETTINGS: SandboxSettings = {
  image: "ghcr.io/splittingatom/kaiju-sandbox:0.1.0",
  imagePullPolicy: "IfNotPresent",
  imagePullSecrets: [],
  releaseNamespace: "kaiju",
  teamNamespacePrefix: "kaiju-team-",
  serverServiceAccount: "kaiju-server",
  managerClusterRole: "kaiju-abc-sandbox-manager",
  endpoints: {
    server: {
      service: "kaiju-server",
      port: 8081,
      targetPort: 8081,
      podLabels: podLabels("server"),
    },
    modelGateway: {
      service: "kaiju-bifrost",
      port: 8080,
      targetPort: 8080,
      podLabels: podLabels("bifrost"),
    },
    mcpProxy: {
      service: "kaiju-mcp-proxy",
      port: 80,
      targetPort: 8080,
      podLabels: podLabels("mcp-proxy"),
    },
    egressProxy: {
      service: "kaiju-egress-proxy",
      port: 80,
      targetPort: 8080,
      podLabels: podLabels("egress-proxy"),
    },
  },
  resources: {
    requests: { cpu: "500m", memory: "1Gi" },
    limits: { cpu: "2", memory: "4Gi" },
  },
  ephemeralStorage: { request: "1Gi", limit: "4Gi" },
  modelGatewayAccess: false,
  workspace: { size: "10Gi", storageClass: "" },
  tmpSize: "2Gi",
  homeSize: "1Gi",
  teamQuota: {
    "requests.cpu": "20",
    "requests.memory": "40Gi",
    "limits.cpu": "40",
    "limits.memory": "80Gi",
    "requests.ephemeral-storage": "40Gi",
    "limits.ephemeral-storage": "160Gi",
    "requests.storage": "500Gi",
    persistentvolumeclaims: "50",
    pods: "50",
  },
  warmPool: { replicasPerTeam: 1 },
  hibernation: {
    enabled: true,
    idleMinutes: 15,
    sweepSeconds: 60,
    reclaim: { enabled: false, dormantDays: 30 },
  },
  workspaceSync: {
    enabled: true,
    pushIntervalSeconds: 60,
    maxFileSize: "1Gi",
    maxFiles: 100_000,
    collectSeconds: 3600,
  },
  toolExecutor: { enabled: false },
  volumeLoss: { detection: true, graceMinutes: 30 },
  sessionMetrics: { enabled: true },
  skillEval: { maxConcurrentPerTeam: 4, workspaceSize: "2Gi" },
};

/** One Ed25519 pair per audience, fresh per test process (KOBE-513). */
export const KEY_PAIRS = {
  "kobe.sandbox-wire": generateSessionKeyPair(),
  "kobe.model-gateway": generateSessionKeyPair(),
  "kobe.mcp-proxy": generateSessionKeyPair(),
  "kobe.egress-proxy": generateSessionKeyPair(),
} as const;

/** The server's signing keys. */
export const KEYS: SessionKeys = {
  "kobe.sandbox-wire": KEY_PAIRS["kobe.sandbox-wire"].signing,
  "kobe.model-gateway": KEY_PAIRS["kobe.model-gateway"].signing,
  "kobe.mcp-proxy": KEY_PAIRS["kobe.mcp-proxy"].signing,
  "kobe.egress-proxy": KEY_PAIRS["kobe.egress-proxy"].signing,
};

/** The matching public keys (what each verifier holds). */
export const VERIFY_KEYS: SessionVerifyKeySets = {
  "kobe.sandbox-wire": verifyKeysOf(KEYS["kobe.sandbox-wire"]),
  "kobe.model-gateway": verifyKeysOf(KEYS["kobe.model-gateway"]),
  "kobe.mcp-proxy": verifyKeysOf(KEYS["kobe.mcp-proxy"]),
  "kobe.egress-proxy": verifyKeysOf(KEYS["kobe.egress-proxy"]),
};

export const CLUSTER_IPS = {
  "kaiju-server": "10.43.0.10",
  "kaiju-bifrost": "10.43.0.11",
  "kaiju-mcp-proxy": "10.43.0.12",
  "kaiju-egress-proxy": "10.43.0.13",
} as const;

/** RuntimeClasses and the release's Services, as a real cluster has them. */
export function seedCluster(fake: FakeKube, handler = "runsc"): void {
  fake.seed({
    apiVersion: "node.k8s.io/v1",
    kind: "RuntimeClass",
    metadata: { name: "gvisor" },
    handler,
  });
  fake.seed({
    apiVersion: "node.k8s.io/v1",
    kind: "RuntimeClass",
    metadata: { name: "runc" },
    handler: "runc",
  });
  for (const [name, ip] of Object.entries(CLUSTER_IPS)) {
    fake.seed({
      apiVersion: "v1",
      kind: "Service",
      metadata: { name, namespace: "kaiju" },
      spec: { clusterIP: ip },
    });
  }
}

/** A real isolation gate whose RuntimeClass list comes from the fake cluster. */
export function gateFor(fake: FakeKube): IsolationGate {
  return createIsolationGate({
    runtimeClassName: "gvisor",
    listRuntimeClasses: async () => fake.all("RuntimeClass") as unknown as RuntimeClassLike[],
  });
}

/** Narrows away undefined in tests (instead of non-null assertions). */
export function must<T>(value: T | undefined | null, what = "value"): T {
  if (value === undefined || value === null) throw new Error(`expected ${what}`);
  return value;
}
