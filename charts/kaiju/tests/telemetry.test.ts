import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import { AddressPolicy } from "../../../packages/address-policy/src/index.js";
import { generateSessionKeyPair } from "../../../packages/session-token/src/index.js";
import { loadConfig as loadEgressConfig } from "../../../services/egress-proxy/src/config.js";

// Render tests for OpenTelemetry tracing values (KOBE-10).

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
// The services that dial the collector themselves. The egress proxy carries sandbox traffic: its
// spans go through the server (relay, KOBE-643) and it holds no collector URL or credential.
const SERVICES = ["kaiju-server", "kaiju-scheduler", "kaiju-mcp-proxy", "kaiju-model-gateway"];

type Manifest = { kind: string; metadata: { name: string }; [k: string]: any };

function render(values: Record<string, string> = {}): Manifest[] {
  const args = Object.entries({ ...BASE, ...values }).flatMap(([k, v]) => ["--set", `${k}=${v}`]);
  const out = execFileSync(HELM, ["template", "kaiju", CHART_DIR, "-n", "kaiju", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });
  return parseAllDocuments(out)
    .map((d) => d.toJSON() as Manifest | null)
    .filter((m): m is Manifest => m !== null);
}

const otelEnv = (ms: Manifest[], deployment: string) =>
  (
    (ms.find((m) => m.kind === "Deployment" && m.metadata.name === deployment)?.spec.template.spec
      .containers[0].env ?? []) as any[]
  ).filter((e) => e.name.startsWith("KAIJU_OTEL_") && !e.name.startsWith("KAIJU_OTEL_CONFIG_"));

const deploymentEnv = (ms: Manifest[], deployment: string) =>
  (ms.find((m) => m.kind === "Deployment" && m.metadata.name === deployment)?.spec.template.spec
    .containers[0].env ?? []) as any[];

const policy = (ms: Manifest[], name: string) =>
  ms.find((m) => m.kind === "NetworkPolicy" && m.metadata.name === name);

describe("tracing values (KOBE-10)", () => {
  it("sets nothing by default (tracing off)", () => {
    const ms = render();
    for (const d of SERVICES) expect(otelEnv(ms, d), d).toEqual([]);
  });

  it("points every instrumented service at the endpoint, content capture off", () => {
    const ms = render({ "telemetry.endpoint": "http://otel:4318" });
    for (const d of SERVICES) {
      expect(otelEnv(ms, d), d).toEqual([
        { name: "KAIJU_OTEL_ENDPOINT", value: "http://otel:4318" },
        { name: "KAIJU_OTEL_CAPTURE_CONTENT", value: "false" },
      ]);
    }
  });

  it("opts in to content capture and reads headers from a Secret", () => {
    const ms = render({
      "telemetry.endpoint": "http://otel:4318",
      "telemetry.captureContent": "true",
      "telemetry.headersSecret": "otel-auth",
    });
    expect(otelEnv(ms, "kaiju-model-gateway")).toEqual([
      { name: "KAIJU_OTEL_ENDPOINT", value: "http://otel:4318" },
      { name: "KAIJU_OTEL_CAPTURE_CONTENT", value: "true" },
      {
        name: "KAIJU_OTEL_HEADERS",
        valueFrom: { secretKeyRef: { name: "otel-auth", key: "headers" } },
      },
    ]);
  });
});

describe("sandboxes hold no collector URL or credential (KOBE-274 ac-3)", () => {
  it("renders the endpoint and the headers Secret into the five services only", () => {
    const ms = render({
      "telemetry.endpoint": "http://otel-collector.example:4318",
      "telemetry.headersSecret": "otel-auth",
    });
    const holders = ms
      .filter((m) => /otel-collector\.example|otel-auth/.test(JSON.stringify(m)))
      .map((m) => `${m.kind}/${m.metadata.name}`)
      .sort();
    expect(holders).toEqual(SERVICES.map((d) => `Deployment/${d}`).sort());
    // Nothing the server hands to sandboxes (its sandbox config) names the collector.
    const server = ms.find((m) => m.kind === "Deployment" && m.metadata.name === "kaiju-server");
    const sandboxConfig = (server?.spec.template.spec.containers[0].env as any[]).filter((e) =>
      /^KAIJU_SANDBOX_/.test(e.name),
    );
    expect(JSON.stringify(sandboxConfig)).not.toMatch(/otel|4318/i);
  });
});

describe("tracing set in the Site console (KOBE-643)", () => {
  const EGRESS = {
    "telemetry.allowedEgress[0].cidr": "192.0.2.40/32",
    "telemetry.allowedEgress[0].ports[0]": "4318",
    "telemetry.allowedEgress[1].cidr": "203.0.113.0/24",
    "telemetry.allowedEgress[1].ports[0]": "443",
  };

  it("lets the proxies, the gateway and the scheduler ask the server, each with its own key", () => {
    const ms = render();
    const keys = Object.fromEntries(
      ["kaiju-mcp-proxy", "kaiju-egress-proxy", "kaiju-model-gateway", "kaiju-scheduler"].map(
        (d) => {
          const env = deploymentEnv(ms, d);
          expect(env.find((e) => e.name === "KAIJU_OTEL_CONFIG_URL")?.value, d).toBe(
            "http://kaiju-server:8082",
          );
          return [
            d,
            env.find((e) => e.name === "KAIJU_OTEL_CONFIG_KEY")?.valueFrom.secretKeyRef.name,
          ];
        },
      ),
    );
    expect(keys).toEqual({
      "kaiju-mcp-proxy": "kaiju-mcp-proxy-internal",
      "kaiju-egress-proxy": "kaiju-egress-proxy-internal",
      "kaiju-model-gateway": "kaiju-model-gateway-internal",
      "kaiju-scheduler": "kaiju-scheduler-internal",
    });
    for (const name of ["kaiju-model-gateway-internal", "kaiju-scheduler-internal"]) {
      expect(
        ms.some((m) => m.kind === "Secret" && m.metadata.name === name),
        name,
      ).toBe(true);
    }
    const server = deploymentEnv(ms, "kaiju-server");
    expect(server.find((e) => e.name === "KAIJU_MODEL_GATEWAY_INTERNAL_KEY")?.valueFrom).toEqual({
      secretKeyRef: { name: "kaiju-model-gateway-internal", key: "key" },
    });
    // KOBE-932: the scheduler holds its own key, never the envelope key.
    expect(server.find((e) => e.name === "KAIJU_SCHEDULER_INTERNAL_KEY")?.valueFrom).toEqual({
      secretKeyRef: { name: "kaiju-scheduler-internal", key: "key" },
    });
    const scheduler = deploymentEnv(ms, "kaiju-scheduler");
    expect(JSON.stringify(scheduler)).not.toMatch(/envelope|KAIJU_SCHEDULER_INTERNAL_KEY/i);
    for (const d of ["kaiju-mcp-proxy", "kaiju-egress-proxy", "kaiju-model-gateway", "kaiju-web"]) {
      expect(JSON.stringify(deploymentEnv(ms, d)), d).not.toContain("kaiju-scheduler-internal");
    }
    // The server's internal listener admits exactly these callers' pods, nothing else.
    const internal = policy(ms, "kaiju-not-from-sandboxes")?.spec.ingress.find((r: any) =>
      r.ports.some((p: any) => p.port === 8082),
    );
    expect(
      internal.from.map((f: any) => f.podSelector.matchLabels["app.kubernetes.io/component"]),
    ).toEqual(["mcp-proxy", "egress-proxy", "model-gateway", "scheduler"]);
    expect(internal.from.every((f: any) => f.namespaceSelector === undefined)).toBe(true);
    const gw = policy(ms, "kaiju-model-gateway")?.spec.egress;
    expect(JSON.stringify(gw)).toContain('"port":8082');
  });

  it("passes the allowed destinations and the lock to every instrumented service", () => {
    const ms = render({ ...EGRESS, "telemetry.locked": "true" });
    for (const d of SERVICES) {
      expect(otelEnv(ms, d), d).toEqual([
        {
          name: "KAIJU_OTEL_ALLOWED_EGRESS",
          value: JSON.stringify([
            { cidr: "192.0.2.40/32", ports: [4318] },
            { cidr: "203.0.113.0/24", ports: [443] },
          ]),
        },
        { name: "KAIJU_OTEL_LOCKED", value: "true" },
      ]);
    }
  });

  it("renders the allowed destinations into the egress policies of the server, the MCP proxy and the gateway", () => {
    const ms = render({
      ...EGRESS,
      "server.networkPolicy.restrictEgress": "true",
      "server.networkPolicy.kubernetesApi.peers[0].ipBlock.cidr": "10.0.0.1/32",
      "server.networkPolicy.databasePeers[0].ipBlock.cidr": "10.0.0.2/32",
    });
    const rule = {
      to: [{ ipBlock: { cidr: "192.0.2.40/32" } }],
      ports: [{ protocol: "TCP", port: 4318 }],
    };
    for (const name of ["kaiju-server-egress", "kaiju-mcp-proxy", "kaiju-model-gateway"]) {
      const p = policy(ms, name);
      expect(p, name).toBeDefined();
      expect(p?.spec.egress, name).toContainEqual(rule);
    }
  });

  it("refuses an allowed destination without a prefix or ports", () => {
    expect(() =>
      render({
        "telemetry.allowedEgress[0].cidr": "192.0.2.40",
        "telemetry.allowedEgress[0].ports[0]": "4318",
      }),
    ).toThrow();
    expect(() => render({ "telemetry.allowedEgress[0].cidr": "192.0.2.40/32" })).toThrow();
  });
});

describe("the egress proxy never reaches a collector (KOBE-643 review)", () => {
  const LAN = {
    "telemetry.allowedEgress[0].cidr": "192.0.2.40/32",
    "telemetry.allowedEgress[0].ports[0]": "4318",
    "telemetry.endpoint": "http://otel:4318",
    "telemetry.headersSecret": "otel-auth",
  };

  it("relays its spans through the server and holds no collector URL or credential", () => {
    const ms = render(LAN);
    const env = deploymentEnv(ms, "kaiju-egress-proxy").filter((e) =>
      e.name.startsWith("KAIJU_OTEL_"),
    );
    expect(env.map((e) => e.name)).toEqual([
      "KAIJU_OTEL_RELAY",
      "KAIJU_OTEL_CONFIG_URL",
      "KAIJU_OTEL_CONFIG_KEY",
    ]);
    expect(JSON.stringify(env)).not.toMatch(/otel-auth|otel:4318|192\.0\.2\.40/);
  });

  it("renders no telemetry.allowedEgress CIDR into the egress proxy's policy", () => {
    const ms = render(LAN);
    const p = policy(ms, "kaiju-egress-proxy");
    expect(p).toBeDefined();
    expect(JSON.stringify(p)).not.toContain("192.0.2.40");
  });

  it("refuses a sandbox's connection to an allowedEgress address", () => {
    const ms = render(LAN);
    const env = Object.fromEntries(
      deploymentEnv(ms, "kaiju-egress-proxy")
        .filter((e) => typeof e.value === "string")
        .map((e) => [e.name, e.value as string]),
    );
    const config = loadEgressConfig({
      ...env,
      KAIJU_DATABASE_URL: "postgres://x",
      KAIJU_SESSION_VERIFY_KEY_EGRESS_PROXY: generateSessionKeyPair().publicPem,
      KAIJU_EGRESS_INTERNAL_KEY: "i".repeat(40),
    });
    const addresses = new AddressPolicy({
      allowedInternal: config.allowedInternalCidrs,
      internalTargets: config.internalTargets,
    });
    expect(addresses.check("192.0.2.40")).toBe("forbidden");
    expect(addresses.check("192.0.2.40", { internal: true })).toBe("forbidden");
  });
});
