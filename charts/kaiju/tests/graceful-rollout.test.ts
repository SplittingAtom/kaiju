import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

// KOBE-1155: rolling updates without "Kaiju is unreachable". Every Kaiju Node service surges a new
// pod before the old one goes (maxUnavailable 0), the old one sleeps in preStop so the ingress and
// the Service drop it before SIGTERM, and gets enough grace to drain; the server and the web keep
// idle connections open longer than the ingress proxy pools them.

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

function helm(values: Record<string, string>): string {
  const args = Object.entries({ ...BASE, ...values }).flatMap(([k, v]) => ["--set", `${k}=${v}`]);
  return execFileSync(HELM, ["template", "kaiju", CHART_DIR, "-n", "kaiju", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });
}

function render(values: Record<string, string> = {}): Manifest[] {
  return parseAllDocuments(helm(values))
    .map((d) => d.toJS() as Manifest | null)
    .filter((d): d is Manifest => d !== null);
}

function renderError(values: Record<string, string>): string {
  try {
    helm(values);
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? e);
  }
  throw new Error("expected the render to fail");
}

const deployment = (ms: Manifest[], c: string) =>
  ms.find((m) => m.kind === "Deployment" && m.metadata.name === `kaiju-${c}`);
const container = (ms: Manifest[], c: string) =>
  deployment(ms, c)?.spec.template.spec.containers.find((x: { name: string }) => x.name === c);
const envOf = (ms: Manifest[], c: string, name: string) =>
  container(ms, c)?.env.find((e: { name: string }) => e.name === name)?.value;

const NODE_SERVICES = ["web", "server", "scheduler", "mcp-proxy", "egress-proxy", "model-gateway"];

describe("graceful rollout (KOBE-1155)", () => {
  const ms = render();

  it.each(NODE_SERVICES)("%s: surge first, never below the wanted replicas", (c) => {
    expect(deployment(ms, c)?.spec.strategy).toEqual({
      type: "RollingUpdate",
      rollingUpdate: { maxUnavailable: 0, maxSurge: 1 },
    });
  });

  it.each(NODE_SERVICES)("%s: preStop sleep, then a grace period that covers the drain", (c) => {
    expect(container(ms, c)?.lifecycle).toEqual({ preStop: { sleep: { seconds: 5 } } });
    expect(deployment(ms, c)?.spec.template.spec.terminationGracePeriodSeconds).toBe(45);
  });

  it("server and web keep idle connections longer than the ingress pools them (90 s)", () => {
    expect(envOf(ms, "server", "KAIJU_HTTP_KEEP_ALIVE_SECONDS")).toBe("95");
    // Next.js standalone reads KEEP_ALIVE_TIMEOUT in milliseconds.
    expect(envOf(ms, "web", "KEEP_ALIVE_TIMEOUT")).toBe("95000");
  });

  it("takes overrides", () => {
    const o = render({
      "serving.preStopSeconds": "10",
      "serving.terminationGracePeriodSeconds": "60",
      "serving.keepAliveTimeoutSeconds": "650",
    });
    expect(container(o, "server")?.lifecycle.preStop.sleep.seconds).toBe(10);
    expect(deployment(o, "web")?.spec.template.spec.terminationGracePeriodSeconds).toBe(60);
    expect(envOf(o, "server", "KAIJU_HTTP_KEEP_ALIVE_SECONDS")).toBe("650");
    expect(envOf(o, "web", "KEEP_ALIVE_TIMEOUT")).toBe("650000");
  });

  it("preStop 0 leaves the hook out", () => {
    expect(
      container(render({ "serving.preStopSeconds": "0" }), "server")?.lifecycle,
    ).toBeUndefined();
  });

  it("refuses a grace period that cannot cover preStop and the server's drain", () => {
    expect(
      renderError({
        "serving.preStopSeconds": "20",
        "serving.terminationGracePeriodSeconds": "30",
      }),
    ).toMatch(/terminationGracePeriodSeconds/);
  });

  it("schema: validates the keys", () => {
    expect(renderError({ "serving.preStopSeconds": "-1" })).toMatch(/preStopSeconds/);
    expect(renderError({ "serving.keepAliveTimeoutSeconds": "0" })).toMatch(
      /keepAliveTimeoutSeconds/,
    );
    expect(renderError({ "serving.bogus": "1" })).toMatch(/additional properties/i);
  });
});
