import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

// Postgres connection budget (KOBE-736): pool sizes per component, the server's budget inputs and
// the bundled CloudNativePG Cluster's postgresql.parameters passthrough.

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

type Env = { name: string; value?: string };
type Manifest = { kind: string; metadata: { name: string }; [k: string]: any };

function helm(values: Record<string, string>, strings: Record<string, string> = {}): string {
  const args = [
    ...Object.entries({ ...BASE, ...values }).flatMap(([k, v]) => ["--set", `${k}=${v}`]),
    ...Object.entries(strings).flatMap(([k, v]) => ["--set-string", `${k}=${v}`]),
  ];
  return execFileSync(HELM, ["template", "kaiju", CHART_DIR, "-n", "kaiju", ...args], {
    encoding: "utf8",
    stdio: "pipe",
  });
}

function render(
  values: Record<string, string> = {},
  strings: Record<string, string> = {},
): Manifest[] {
  return parseAllDocuments(helm(values, strings))
    .map((d) => d.toJS() as Manifest | null)
    .filter((d): d is Manifest => d !== null);
}

const env = (ms: Manifest[], name: string): Env[] =>
  ms.find((m) => m.kind === "Deployment" && m.metadata.name === name)?.spec.template.spec
    .containers[0].env ?? [];
const value = (e: Env[], name: string) => e.find((x) => x.name === name)?.value;

describe("Postgres connection budget (KOBE-736)", () => {
  it("passes each component's pool size and the server's budget inputs at the defaults", () => {
    const ms = render();
    const server = env(ms, "kaiju-server");
    expect(value(server, "KAIJU_DB_POOL_MAX")).toBe("10");
    expect(value(server, "KAIJU_DB_STREAM_POOL_MAX")).toBe("4");
    expect(value(server, "KAIJU_DB_BUDGET_SERVER_REPLICAS")).toBe("2");
    // scheduler 1 x (10 + 4 Site facts + 1) + model gateway 2 x (10 + 1 + 2 rate limiter)
    // + egress proxy 1 x (10 + 1)
    expect(value(server, "KAIJU_DB_BUDGET_PEER_CONNECTIONS")).toBe("52");
    for (const name of ["kaiju-scheduler", "kaiju-model-gateway", "kaiju-egress-proxy"]) {
      expect(value(env(ms, name), "KAIJU_DB_POOL_MAX"), name).toBe("10");
    }
    expect(value(env(ms, "kaiju-scheduler"), "KAIJU_DB_STREAM_POOL_MAX")).toBeUndefined();
  });

  it("follows the configured pool sizes and replica counts", () => {
    const ms = render({
      "server.replicas": "3",
      "server.database.poolMax": "20",
      "server.database.streamPoolMax": "6",
      "scheduler.database.poolMax": "4",
      "modelGateway.replicas": "3",
      "modelGateway.database.poolMax": "5",
      "modelGateway.database.ratePoolMax": "3",
      "egressProxy.replicas": "2",
      "egressProxy.database.poolMax": "8",
    });
    const server = env(ms, "kaiju-server");
    expect(value(server, "KAIJU_DB_POOL_MAX")).toBe("20");
    expect(value(server, "KAIJU_DB_STREAM_POOL_MAX")).toBe("6");
    expect(value(server, "KAIJU_DB_BUDGET_SERVER_REPLICAS")).toBe("3");
    // 1 x (4 + 4 Site facts + 1) + 3 x (5 + 1 + 3 rate limiter) + 2 x (8 + 1)
    expect(value(server, "KAIJU_DB_BUDGET_PEER_CONNECTIONS")).toBe("54");
    expect(value(env(ms, "kaiju-model-gateway"), "KAIJU_MODEL_GATEWAY_RATE_POOL_MAX")).toBe("3");
    expect(value(env(ms, "kaiju-model-gateway"), "KAIJU_DB_POOL_MAX")).toBe("5");
    expect(value(env(ms, "kaiju-egress-proxy"), "KAIJU_DB_POOL_MAX")).toBe("8");
  });

  it("counts the scheduler's Site facts pool at the server's size (KOBE-966)", () => {
    // The chart cannot read the constant: pin that its 4 is SITE_FACTS_POOL_MAX.
    const budget = readFileSync(
      new URL("../../../services/server/src/startup/db-budget.ts", import.meta.url),
      "utf8",
    );
    expect(budget).toMatch(/export const SITE_FACTS_POOL_MAX = 4;/);
    const helpers = readFileSync(new URL("../templates/_helpers.tpl", import.meta.url), "utf8");
    expect(helpers).toMatch(/\$siteFacts := 4/);
  });

  it("rejects a pool size outside 1..200", () => {
    expect(() => helm({ "server.database.poolMax": "0" })).toThrow(/poolMax/);
    expect(() => helm({ "modelGateway.database.poolMax": "500" })).toThrow(/poolMax/);
  });

  it("passes postgres.cnpg.parameters verbatim to the Cluster, as strings", () => {
    const ms = render(
      { "postgres.mode": "cnpg", "postgres.external.existingSecret": "" },
      {
        "postgres.cnpg.parameters.max_connections": "200",
        "postgres.cnpg.parameters.shared_buffers": "512MB",
      },
    );
    const cluster = ms.find((m) => m.kind === "Cluster");
    expect(cluster?.spec.postgresql).toEqual({
      parameters: { max_connections: "200", shared_buffers: "512MB" },
    });
  });

  it("renders no postgresql section without parameters, and refuses non-string values", () => {
    const cluster = render({
      "postgres.mode": "cnpg",
      "postgres.external.existingSecret": "",
    }).find((m) => m.kind === "Cluster");
    expect(cluster?.spec.postgresql).toBeUndefined();
    expect(() =>
      execFileSync(
        HELM,
        [
          "template",
          "kaiju",
          CHART_DIR,
          ...Object.entries({
            ...BASE,
            "postgres.mode": "cnpg",
            "postgres.external.existingSecret": "",
          }).flatMap(([k, v]) => ["--set", `${k}=${v}`]),
          "--set-json",
          'postgres.cnpg.parameters={"max_connections":200}',
        ],
        { encoding: "utf8", stdio: "pipe" },
      ),
    ).toThrow(/parameters/);
  });
});
