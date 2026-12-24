import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { loadConfig as loadShimConfig } from "../../../services/model-gateway/src/config.js";
import { loadModelsConfig } from "../../../services/server/src/models/config.js";
import { generateSessionKeyPair } from "../../../packages/session-token/src/index.js";

// Render tests for the model gateway (KOBE-40): Bifrost, the model-gateway shim, their secrets
// and NetworkPolicies, and how sandboxes reach them.

const CHART_DIR = fileURLToPath(new URL("..", import.meta.url));
const HELM = process.env.HELM_BIN ?? "helm";
const BASE: Record<string, string> = {
  "ingress.host": "kaiju.example.com",
  "postgres.external.existingSecret": "kaiju-db",
  "s3.endpoint": "https://s3.example.com",
  "s3.bucket": "kaiju",
  "s3.existingSecret": "kaiju-s3",
  "smtp.host": "smtp.example.com",
  "smtp.from": "Kaiju <kaiju@example.com>",
  "global.allowGeneratedSecretsOffline": "true",
};

type Manifest = { kind: string; metadata: { name: string }; [k: string]: any };
type EnvVar = { name: string; value?: string; valueFrom?: any };

function helm(values: Record<string, string>, json: Record<string, unknown> = {}): string {
  const args = [
    ...Object.entries({ ...BASE, ...values }).flatMap(([k, v]) => ["--set", `${k}=${v}`]),
    ...Object.entries(json).flatMap(([k, v]) => ["--set-json", `${k}=${JSON.stringify(v)}`]),
  ];
  return execFileSync(HELM, ["template", "kaiju", CHART_DIR, "-n", "kaiju", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });
}

function render(values: Record<string, string> = {}, json: Record<string, unknown> = {}) {
  return parseAllDocuments(helm(values, json))
    .map((d) => d.toJSON() as Manifest | null)
    .filter((m): m is Manifest => m !== null);
}

const find = (ms: Manifest[], kind: string, name: string) =>
  ms.find((m) => m.kind === kind && m.metadata.name === name);
const pod = (ms: Manifest[], name: string) => find(ms, "Deployment", name)?.spec.template.spec;
const env = (ms: Manifest[], name: string): EnvVar[] => pod(ms, name)?.containers[0].env ?? [];
const secretKeys = (vars: EnvVar[]) =>
  vars
    .filter((v) => v.valueFrom?.secretKeyRef)
    .map((v) => `${v.valueFrom.secretKeyRef.name}/${v.valueFrom.secretKeyRef.key}`)
    .sort();
/** Env as a service would see it: Secret references replaced by distinct 48-char stand-ins. */
const resolved = (vars: EnvVar[]) =>
  Object.fromEntries(
    vars.map((v, i) => [v.name, v.value ?? `${String(i).padStart(2, "0")}${"s".repeat(46)}`]),
  );

describe("Bifrost", () => {
  const ms = render();
  const spec = pod(ms, "kaiju-bifrost");

  it("runs the pinned Apache-2.0 image by digest, one replica, never two at once", () => {
    expect(spec?.containers[0].image).toBe(
      "docker.io/maximhq/bifrost:v2.9.1@sha256:f258ac001ad64e708be5b477f1648683cc1edc6dbe693aa48195a0526caa7fac",
    );
    const deployment = find(ms, "Deployment", "kaiju-bifrost");
    expect(deployment?.spec.replicas).toBe(1);
    expect(deployment?.spec.strategy).toEqual({ type: "Recreate" });
    expect(() => helm({ "bifrost.replicas": "2" })).toThrow(/maximum|replicas/);
  });

  it("gives its probes room on a loaded node (KOBE-242: a 1 s timeout restarted it in CI)", () => {
    const c = spec?.containers[0];
    expect(c.livenessProbe.timeoutSeconds).toBeGreaterThanOrEqual(5);
    expect(c.livenessProbe.failureThreshold).toBeGreaterThanOrEqual(6);
    expect(c.readinessProbe.timeoutSeconds).toBeGreaterThanOrEqual(5);
  });

  it("pins the same image Dependabot tracks (images/bifrost/Dockerfile)", () => {
    const tracked = readFileSync(
      fileURLToPath(new URL("../../../images/bifrost/Dockerfile", import.meta.url)),
      "utf8",
    );
    const from = /^FROM (\S+)$/m.exec(tracked)?.[1];
    expect(spec?.containers[0].image).toBe(from);
    const defaults = readFileSync(
      fileURLToPath(new URL("../templates/_models.tpl", import.meta.url)),
      "utf8",
    );
    const [, repo, tag, digest] = /^(.+):([^:@]+)@(sha256:[0-9a-f]{64})$/.exec(from ?? "") ?? [];
    expect(defaults).toContain(`"repository" "${repo}" "tag" "${tag}" "digest" "${digest}"`);
  });

  it("keeps its store on a volume and reads a secret-free config.json", () => {
    expect(find(ms, "PersistentVolumeClaim", "kaiju-bifrost")).toBeDefined();
    const config = JSON.parse(find(ms, "ConfigMap", "kaiju-bifrost")?.data["config.json"]);
    expect(config.client).toMatchObject({
      enforce_auth_on_inference: true,
      allow_direct_keys: false,
      enable_logging: false,
      disable_content_logging: true,
    });
    expect(config.governance.auth_config).toEqual({
      admin_username: "env.BIFROST_ADMIN_USERNAME",
      admin_password: "env.BIFROST_ADMIN_PASSWORD",
      is_enabled: true,
    });
    expect(config.encryption_key).toBe("env.BIFROST_ENCRYPTION_KEY");
    expect(config.logs_store).toEqual({ enabled: false });
    const mounts = spec?.containers[0].volumeMounts as { mountPath: string; readOnly?: boolean }[];
    expect(mounts).toContainEqual(
      expect.objectContaining({ mountPath: "/app/data/config.json", readOnly: true }),
    );
  });

  it("KOBE-1060: reads empty local datasheets, never getbifrost.ai, unless downloadDatasheets", () => {
    const cm = find(ms, "ConfigMap", "kaiju-bifrost");
    const config = JSON.parse(cm?.data["config.json"]);
    expect(config.framework).toEqual({
      pricing: {
        pricing_url: "file:///app/datasheets/pricing.json",
        model_parameters_url: "file:///app/datasheets/model-parameters.json",
        mcp_library_sync_interval: 0,
      },
    });
    expect(cm?.data["config.json"]).not.toContain("getbifrost");
    expect(JSON.parse(cm?.data["pricing.json"])).toEqual({});
    expect(JSON.parse(cm?.data["model-parameters.json"])).toEqual({});
    const mounts = spec?.containers[0].volumeMounts as { name: string; mountPath: string }[];
    expect(mounts).toContainEqual({
      name: "datasheets",
      mountPath: "/app/datasheets",
      readOnly: true,
    });
    const volumes = spec?.volumes as { name: string; configMap?: { items?: unknown[] } }[];
    expect(volumes.find((v) => v.name === "datasheets")?.configMap?.items).toEqual([
      { key: "pricing.json", path: "pricing.json" },
      { key: "model-parameters.json", path: "model-parameters.json" },
    ]);

    // Re-enabled: the URLs are written explicitly (Bifrost keeps the last ones in its store).
    const on = render({ "bifrost.downloadDatasheets": "true" });
    const onConfig = JSON.parse(find(on, "ConfigMap", "kaiju-bifrost")?.data["config.json"]);
    expect(onConfig.framework.pricing).toEqual({
      pricing_url: "https://getbifrost.ai/datasheet",
      model_parameters_url: "https://getbifrost.ai/datasheet/model-parameters",
      mcp_library_sync_interval: 0,
    });
  });

  it("gets its admin password and encryption key, nothing else", () => {
    expect(secretKeys(env(ms, "kaiju-bifrost"))).toEqual([
      "kaiju-model-keys/bifrost-admin-password",
      "kaiju-model-keys/bifrost-encryption-key",
    ]);
  });

  it("generates the model secrets once (kept), or uses bifrost.keysSecret", () => {
    const secret = find(ms, "Secret", "kaiju-model-keys");
    expect(Object.keys(secret?.stringData ?? {}).sort()).toEqual([
      "bifrost-admin-password",
      "bifrost-encryption-key",
      "provider-keys",
      "virtual-keys",
    ]);
    expect(secret?.metadata.annotations).toEqual({ "helm.sh/resource-policy": "keep" });
    const own = render({ "bifrost.keysSecret": "my-model-keys" });
    expect(find(own, "Secret", "kaiju-model-keys")).toBeUndefined();
    expect(secretKeys(env(own, "kaiju-model-gateway"))).toContain("my-model-keys/virtual-keys");
  });
});

describe("who holds which secret", () => {
  const ms = render();

  it("the server reconciles Bifrost: admin password and both sealing secrets", () => {
    const vars = env(ms, "kaiju-server");
    expect(secretKeys(vars).filter((k) => k.startsWith("kaiju-model-keys/"))).toEqual([
      "kaiju-model-keys/bifrost-admin-password",
      "kaiju-model-keys/provider-keys",
      "kaiju-model-keys/provider-keys-previous",
      "kaiju-model-keys/virtual-keys",
      "kaiju-model-keys/virtual-keys-previous",
    ]);
    const previous = vars.filter((v) => v.name.endsWith("_PREVIOUS"));
    expect(previous.every((v) => v.valueFrom.secretKeyRef.optional === true)).toBe(true);
    expect(vars).toContainEqual({ name: "KAIJU_MODELS_ALLOW_UNSAFE_ENDPOINTS", value: "false" });
    expect(loadModelsConfig(resolved(vars))).toMatchObject({
      bifrostUrl: "http://kaiju-bifrost:8080",
      adminUsername: "kobe",
    });
  });

  it("the scheduler holds no model secret", () => {
    expect(secretKeys(env(ms, "kaiju-scheduler")).filter((k) => k.includes("model"))).toEqual([]);
  });

  it("the shim holds only its public key, the trace-span secret and the virtual-key secret", () => {
    const vars = env(ms, "kaiju-model-gateway");
    expect(secretKeys(vars)).toEqual([
      "kaiju-db/app-url",
      "kaiju-model-gateway-internal/key",
      "kaiju-model-keys/virtual-keys",
      "kaiju-model-keys/virtual-keys-previous",
      "kaiju-sandbox-session-keys/trace-span",
    ]);
    // KOBE-513: the session-token key is public, from the verify-keys ConfigMap.
    expect(vars).toContainEqual({
      name: "KAIJU_SESSION_VERIFY_KEY_MODEL_GATEWAY",
      valueFrom: {
        configMapKeyRef: { name: "kaiju-sandbox-session-verify-keys", key: "model-gateway" },
      },
    });
    const shimEnv = {
      ...resolved(vars.filter((v) => !v.name.endsWith("_PREVIOUS"))),
      KAIJU_SESSION_VERIFY_KEY_MODEL_GATEWAY: generateSessionKeyPair().publicPem,
    };
    expect(loadShimConfig(shimEnv)).toMatchObject({
      bifrostUrl: "http://kaiju-bifrost:8080",
      maxCallsPerSandbox: 16,
      maxBodyBytes: 8 * 1024 * 1024,
      inflightBytes: 128 * 1024 * 1024,
      rateBurst: 60,
      cacheTtlMs: 5_000,
    });
    expect(find(ms, "Deployment", "kaiju-model-gateway")?.spec.replicas).toBe(2);
    const init = pod(ms, "kaiju-model-gateway")?.initContainers as { name: string }[];
    expect(init.map((c) => c.name)).toEqual(["wait-for-migrations"]);
  });
});

describe("shim sizing", () => {
  it("refuses a memory limit below the in-flight byte budget + 256Mi (no OOM by uploads)", () => {
    expect(() => helm({ "modelGateway.resources.limits.memory": "256Mi" })).toThrow(
      /must be at least modelGateway.limits.inflightBytes/,
    );
    expect(() =>
      helm({
        "modelGateway.resources.limits.memory": "1Gi",
        "modelGateway.limits.inflightBytes": "536870912",
      }),
    ).not.toThrow();
  });

  it("the operator switch for unsafe endpoints reaches the server only", () => {
    const ms = render({ "bifrost.allowUnsafeProviderEndpoints": "true" });
    expect(env(ms, "kaiju-server")).toContainEqual({
      name: "KAIJU_MODELS_ALLOW_UNSAFE_ENDPOINTS",
      value: "true",
    });
    expect(env(ms, "kaiju-model-gateway").map((v) => v.name)).not.toContain(
      "KAIJU_MODELS_ALLOW_UNSAFE_ENDPOINTS",
    );
  });
});

describe("server calls (KOBE-219)", () => {
  const ms = render();

  it("gives the server the gateway's in-cluster URL; its config accepts it", () => {
    const vars = env(ms, "kaiju-server");
    expect(vars).toContainEqual({
      name: "KAIJU_MODEL_GATEWAY_URL",
      value: "http://kaiju-model-gateway",
    });
    // Server calls are signed with the model-gateway private key (KOBE-521).
    expect(vars.map((v) => v.name)).toContain("KAIJU_SESSION_SIGNING_KEY_MODEL_GATEWAY");
    expect(vars.map((v) => v.name)).not.toContain("KAIJU_SESSION_KEY_MODEL_GATEWAY");
    // The scheduler starts no server calls: no gateway URL there.
    expect(env(ms, "kaiju-scheduler").map((v) => v.name)).not.toContain("KAIJU_MODEL_GATEWAY_URL");
  });
});

describe("network policies", () => {
  const ms = render({ "postgres.mode": "cnpg" });
  const policy = (name: string) => find(ms, "NetworkPolicy", name)?.spec;
  const component = (c: string) => ({
    "app.kubernetes.io/name": "kobe",
    "app.kubernetes.io/instance": "kaiju",
    "app.kubernetes.io/component": c,
  });

  it("Bifrost admits only the shim and the server, on its port; never sandboxes", () => {
    expect(policy("kaiju-bifrost")?.ingress).toEqual([
      {
        from: [
          { podSelector: { matchLabels: component("model-gateway") } },
          { podSelector: { matchLabels: component("server") } },
        ],
        ports: [{ protocol: "TCP", port: 8080 }],
      },
    ]);
    expect(JSON.stringify(policy("kaiju-bifrost")?.ingress)).not.toContain("team-namespace");
  });

  it("Bifrost's own egress: DNS and public addresses on 443, plus explicit local-model rules", () => {
    const egress = policy("kaiju-bifrost")?.egress as any[];
    // DNS, public 443 and the in-cluster embedding service (KOBE-659, on by default).
    expect(egress).toHaveLength(3);
    expect(egress[2].to).toEqual([{ podSelector: { matchLabels: component("embeddings") } }]);
    expect(egress[1].to[0].ipBlock.except).toEqual(
      expect.arrayContaining(["10.0.0.0/8", "169.254.0.0/16", "192.168.0.0/16"]),
    );
    expect(egress[1].ports).toEqual([{ protocol: "TCP", port: 443 }]);
    const ollama = {
      to: [{ ipBlock: { cidr: "10.20.30.40/32" } }],
      ports: [{ protocol: "TCP", port: 11434 }],
    };
    const local = render({}, { "bifrost.networkPolicy.extraEgress": [ollama] });
    expect(find(local, "NetworkPolicy", "kaiju-bifrost")?.spec.egress).toContainEqual(ollama);
  });

  it("the shim admits only team namespaces and the server (KOBE-219), and reaches only DNS, Bifrost, Postgres and the server's internal port", () => {
    const shim = policy("kaiju-model-gateway");
    expect(shim?.ingress).toEqual([
      {
        from: [
          {
            namespaceSelector: { matchLabels: { "kobe.splittingatom.io/team-namespace": "true" } },
          },
          // The server's own calls (auto-titles): its pods only, never the web or the scheduler.
          { podSelector: { matchLabels: component("server") } },
        ],
        ports: [{ protocol: "TCP", port: 8080 }],
      },
    ]);
    expect(shim?.egress[1]).toEqual({
      to: [{ podSelector: { matchLabels: component("bifrost") } }],
      ports: [{ protocol: "TCP", port: 8080 }],
    });
    expect(shim?.egress[2].to[0].podSelector.matchLabels).toEqual({
      "cnpg.io/cluster": "kaiju-pg",
    });
    // KOBE-643: and the server's internal listener (the tracing setting in force).
    expect(shim?.egress[3]).toEqual({
      to: [{ podSelector: { matchLabels: component("server") } }],
      ports: [{ protocol: "TCP", port: 8082 }],
    });
    expect(shim?.egress).toHaveLength(4);
  });

  it("the shim reaches a trace collector only through modelGateway.networkPolicy.extraEgress (KOBE-273)", () => {
    const collector = {
      to: [
        {
          namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "langfuse" } },
          podSelector: { matchLabels: { app: "web" } },
        },
      ],
      ports: [{ protocol: "TCP", port: 3000 }],
    };
    const ms = render({}, { "modelGateway.networkPolicy.extraEgress": [collector] });
    const shim = find(ms, "NetworkPolicy", "kaiju-model-gateway")?.spec;
    expect(shim?.egress).toHaveLength(5);
    expect(shim?.egress).toContainEqual(collector);
  });
});
