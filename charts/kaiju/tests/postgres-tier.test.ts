import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse, parseAllDocuments } from "yaml";
import {
  BASE,
  CHART_DIR,
  HELM,
  must,
  render,
  renderError,
  type Manifest,
} from "./render.test-helpers.js";

// Postgres sizing tiers and CPU throttling alerts (KOBE-1004). KOBE-979 measured the next limit at
// 60 concurrent sessions: the primary's CPU (1.35 of 2 cores, CFS-throttled in ~30 % of periods;
// 30 sessions: 3-4 %). The chart's defaults stay the small tier; examples/postgres-large.yaml is the
// documented larger tier, and metrics.prometheusRule alerts on throttling of the instances.

const LARGE_FILE = fileURLToPath(new URL("../examples/postgres-large.yaml", import.meta.url));
const INSTALL_MD = fileURLToPath(new URL("../../../docs/install.md", import.meta.url));
const METRICS_MD = fileURLToPath(new URL("../../../docs/metrics.md", import.meta.url));
const CNPG = { "postgres.mode": "cnpg" };
const RULE = {
  ...CNPG,
  "metrics.prometheusRule.enabled": "true",
};

/** Renders with BASE, postgres.mode=cnpg and the given values files. */
function renderFiles(files: string[], values: Record<string, string> = {}): Manifest[] {
  const all: Record<string, string> = { ...BASE, ...CNPG, ...values };
  delete all["postgres.external.existingSecret"];
  const args = Object.entries(all).flatMap(([k, v]) => ["--set", `${k}=${v}`]);
  const out = execFileSync(
    HELM,
    ["template", "kaiju", CHART_DIR, "-n", "kaiju", ...files.flatMap((f) => ["-f", f]), ...args],
    { encoding: "utf8", stdio: "pipe" },
  );
  return parseAllDocuments(out)
    .map((d) => d.toJSON() as Manifest | null)
    .filter((m): m is Manifest => m !== null);
}

/** Renders with a values file written from YAML text (numbers stay numbers, unlike --set). */
function renderYaml(valuesYaml: string, values: Record<string, string> = {}): Manifest[] {
  const dir = mkdtempSync(join(tmpdir(), "kaiju-pg-tier-test-"));
  try {
    const file = join(dir, "values.yaml");
    writeFileSync(file, valuesYaml);
    return renderFiles([file], values);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function yamlError(valuesYaml: string): string {
  try {
    renderYaml(valuesYaml);
  } catch (err) {
    return String((err as { stderr?: string }).stderr ?? err);
  }
  throw new Error("expected helm template to fail");
}

const THRESHOLDS = (warning: number, critical: number, extra = "") =>
  `metrics:\n  prometheusRule:\n    enabled: true\n${extra}    postgresCpuThrottling:\n      warning: ${warning}\n      critical: ${critical}\n      for: 5m\n`;

const clusterOf = (ms: Manifest[]) =>
  must(
    ms.find((m) => m.kind === "Cluster"),
    "Cluster",
  );

describe("Postgres sizing tiers (KOBE-1004)", () => {
  it("keeps the small tier as the default (KOBE-966 sizing unchanged)", () => {
    const spec = clusterOf(render(CNPG)).spec;
    expect(spec.resources).toEqual({
      requests: { cpu: "1", memory: "2Gi" },
      limits: { cpu: "2", memory: "2Gi" },
    });
    expect(spec.postgresql.parameters).toMatchObject({
      max_connections: "200",
      shared_buffers: "512MB",
      effective_cache_size: "1536MB",
      work_mem: "8MB",
      maintenance_work_mem: "128MB",
      autovacuum_work_mem: "64MB",
    });
  });

  it("the large tier only sets postgres.cnpg.resources and parameters, so it composes with any install", () => {
    const large = parse(readFileSync(LARGE_FILE, "utf8"));
    expect(Object.keys(large)).toEqual(["postgres"]);
    expect(Object.keys(large.postgres)).toEqual(["cnpg"]);
    expect(Object.keys(large.postgres.cnpg).sort()).toEqual(["parameters", "resources"]);
  });

  it("renders the large tier: 4 CPU / 4 GiB with matching memory settings, other defaults kept", () => {
    const spec = clusterOf(renderFiles([LARGE_FILE])).spec;
    expect(spec.resources).toEqual({
      requests: { cpu: "2", memory: "4Gi" },
      limits: { cpu: "4", memory: "4Gi" },
    });
    expect(spec.postgresql.parameters).toMatchObject({
      max_connections: "300",
      shared_buffers: "1GB",
      effective_cache_size: "3GB",
      work_mem: "16MB",
      maintenance_work_mem: "256MB",
      autovacuum_work_mem: "128MB",
      // Merged over the defaults, not replacing them.
      wal_compression: "on",
      log_lock_waits: "on",
      random_page_cost: "1.1",
    });
  });

  it("the large tier's shared_buffers is a quarter of its memory (well under the chart's 40 % cap)", () => {
    const large = parse(readFileSync(LARGE_FILE, "utf8")).postgres.cnpg;
    expect(large.parameters.shared_buffers).toBe("1GB");
    expect(large.resources.limits.memory).toBe("4Gi");
    expect(large.resources.requests.memory).toBe(large.resources.limits.memory);
  });

  it("still refuses an oversized shared_buffers on top of the large tier", () => {
    expect(() =>
      renderFiles([LARGE_FILE], { "postgres.cnpg.parameters.shared_buffers": "2GB" }),
    ).toThrow(/at most 40%/);
  });

  it("docs/install.md has the sessions-to-tier table and names the example file", () => {
    const doc = readFileSync(INSTALL_MD, "utf8");
    expect(doc).toContain("examples/postgres-large.yaml");
    expect(doc).toMatch(/\|\s*Tier\s*\|/);
    for (const v of ["1GB", "3GB", "16MB", "256MB", "300"]) expect(doc).toContain(v);
  });
});

type Rule = { record?: string; alert?: string; expr: string; for?: string; labels?: any };

function rules(ms: Manifest[]): Rule[] {
  const pr = must(
    ms.find((m) => m.kind === "PrometheusRule"),
    "PrometheusRule",
  );
  return (pr.spec.groups as { rules: Rule[] }[]).flatMap((g) => g.rules);
}

describe("Postgres CPU throttling rules (KOBE-1004)", () => {
  const MONITORING = {
    "metrics.scraper.namespaceSelector.kubernetes\\.io/metadata\\.name": "monitoring",
    "metrics.scraper.podSelector.app\\.kubernetes\\.io/name": "prometheus",
  };

  it("renders no PrometheusRule by default, nor with only a ServiceMonitor", () => {
    expect(render(CNPG).some((m) => m.kind === "PrometheusRule")).toBe(false);
    const withSm = render({ ...CNPG, ...MONITORING, "metrics.serviceMonitor.enabled": "true" });
    expect(withSm.some((m) => m.kind === "PrometheusRule")).toBe(false);
  });

  it("records throttled share and CPU use of the bundled Cluster's postgres containers", () => {
    const rs = rules(render(RULE));
    const throttled = must(
      rs.find((r) => r.record === "kaiju:postgres_cpu_throttled_ratio:rate5m"),
      "throttled ratio record",
    );
    expect(throttled.expr).toContain("container_cpu_cfs_throttled_periods_total");
    expect(throttled.expr).toContain("container_cpu_cfs_periods_total");
    for (const r of rs.filter((x) => x.record?.startsWith("kaiju:postgres_cpu"))) {
      expect(r.expr).toContain('namespace="kaiju"');
      expect(r.expr).toContain('pod=~"kaiju-pg-[0-9]+"');
      expect(r.expr).toContain('container="postgres"');
    }
    expect(rs.some((r) => r.record === "kaiju:postgres_cpu_usage_cores:rate5m")).toBe(true);
  });

  it("alerts at 10 % throttled (warning) and 25 % (critical) for 15 minutes by default", () => {
    const rs = rules(render(RULE));
    const warn = must(
      rs.find((r) => r.alert === "KaijuPostgresCPUThrottling"),
      "warning alert",
    );
    const crit = must(
      rs.find((r) => r.alert === "KaijuPostgresCPUThrottlingHigh"),
      "critical alert",
    );
    expect(warn.expr).toBe("kaiju:postgres_cpu_throttled_ratio:rate5m > 0.1");
    expect(crit.expr).toBe("kaiju:postgres_cpu_throttled_ratio:rate5m > 0.25");
    expect(warn.labels.severity).toBe("warning");
    expect(crit.labels.severity).toBe("critical");
    expect(warn.for).toBe("15m");
    expect(crit.for).toBe("15m");
  });

  it("takes thresholds, duration and labels from values (labels default to the ServiceMonitor's)", () => {
    const ms = renderYaml(THRESHOLDS(0.2, 0.4), { "metrics.serviceMonitor.labels.release": "kps" });
    const rs = rules(ms);
    expect(rs.find((r) => r.alert === "KaijuPostgresCPUThrottling")?.expr).toMatch(/> 0\.2$/);
    expect(rs.find((r) => r.alert === "KaijuPostgresCPUThrottlingHigh")?.expr).toMatch(/> 0\.4$/);
    expect(rs.find((r) => r.alert)?.for).toBe("5m");
    const pr = ms.find((m) => m.kind === "PrometheusRule") as any;
    expect(pr.metadata.labels.release).toBe("kps");
    const own = render({ ...RULE, "metrics.prometheusRule.labels.release": "other" });
    expect((own.find((m) => m.kind === "PrometheusRule") as any).metadata.labels.release).toBe(
      "other",
    );
  });

  it("follows the release name in the pod pattern", () => {
    const out = execFileSync(
      HELM,
      [
        "template",
        "acme",
        CHART_DIR,
        "-n",
        "ops",
        ...Object.entries({ ...BASE, ...RULE }).flatMap(([k, v]) => ["--set", `${k}=${v}`]),
      ],
      { encoding: "utf8" },
    );
    const ms = parseAllDocuments(out)
      .map((d) => d.toJSON() as Manifest | null)
      .filter((m): m is Manifest => m !== null);
    const cluster = clusterOf(ms);
    const expr = must(
      rules(ms).find((r) => r.record),
      "a recording rule",
    ).expr;
    expect(expr).toContain(`pod=~"${cluster.metadata.name}-[0-9]+"`);
    expect(expr).toContain('namespace="ops"');
  });

  // KOBE-1072: the rule now has groups that do not need the bundled Postgres.
  it("leaves the throttling group out with an external Postgres, and refuses with metrics off", () => {
    const external = rules(render({ "metrics.prometheusRule.enabled": "true" }));
    expect(external.some((r) => r.alert === "KaijuPostgresCPUThrottling")).toBe(false);
    expect(external.some((r) => r.alert === "KaijuServiceDown")).toBe(true);
    expect(renderError({ ...RULE, "metrics.enabled": "false" })).toMatch(/metrics\.enabled/);
  });

  it("refuses thresholds outside (0, 1] or a critical below the warning", () => {
    expect(yamlError(THRESHOLDS(1.5, 1))).toMatch(/postgresCpuThrottling\/warning/);
    expect(yamlError(THRESHOLDS(0, 0.25))).toMatch(/postgresCpuThrottling\/warning/);
    expect(yamlError(THRESHOLDS(0.3, 0.2))).toMatch(/critical must not be below its warning/);
    expect(() => renderYaml(THRESHOLDS(0.3, 0.3))).not.toThrow();
  });

  it("docs/metrics.md documents the alerts and the recorded series", () => {
    const doc = readFileSync(METRICS_MD, "utf8");
    for (const name of [
      "metrics.prometheusRule",
      "KaijuPostgresCPUThrottling",
      "KaijuPostgresCPUThrottlingHigh",
      "kaiju:postgres_cpu_throttled_ratio:rate5m",
      "kaiju:postgres_cpu_usage_cores:rate5m",
    ])
      expect(doc).toContain(name);
  });
});
