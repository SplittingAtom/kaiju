import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";
import {
  CHART_DIR,
  HELM,
  helmArgs,
  must,
  render,
  renderError,
  type Manifest,
} from "./render.test-helpers.js";

// Optional alert rules (KOBE-1072) under metrics.prometheusRule (KOBE-1004): service down, model
// gateway 5xx, LISTEN lag, sandbox start failures and slow wakes, Postgres replication (with the
// CloudNativePG exporter scraped, metrics.cnpg). Off by default; each group can be turned off.
// The rendered rules were also checked with `promtool check rules` and `promtool test rules`
// (docs/ledger/KOBE-1072.md).

const METRICS_MD = fileURLToPath(new URL("../../../docs/metrics.md", import.meta.url));
const CNPG = { "postgres.mode": "cnpg", "postgres.cnpg.instances": "3" };
const MONITORING = {
  "metrics.scraper.namespaceSelector.kubernetes\\.io/metadata\\.name": "monitoring",
  "metrics.scraper.podSelector.app\\.kubernetes\\.io/name": "prometheus",
};
const RULE = { "metrics.prometheusRule.enabled": "true" };
const ALL = { ...CNPG, ...MONITORING, ...RULE, "metrics.cnpg.enabled": "true" };

type Rule = {
  record?: string;
  alert?: string;
  expr: string;
  for?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
};
type Group = { name: string; rules: Rule[] };

function groups(ms: Manifest[]): Group[] {
  return must(
    ms.find((m) => m.kind === "PrometheusRule"),
    "PrometheusRule",
  ).spec.groups as Group[];
}
const rulesOf = (ms: Manifest[]) => groups(ms).flatMap((g) => g.rules);
const alert = (ms: Manifest[], name: string) =>
  must(
    rulesOf(ms).find((r) => r.alert === name),
    name,
  );
/** Renders with a values file (numbers stay numbers; `--set` turns 0.2 into a string). */
function renderYaml(valuesYaml: string, values: Record<string, string>): Manifest[] {
  const dir = mkdtempSync(join(tmpdir(), "kaiju-alerts-test-"));
  try {
    const file = join(dir, "values.yaml");
    writeFileSync(file, valuesYaml);
    const out = execFileSync(
      HELM,
      ["template", "kaiju", CHART_DIR, "-n", "kaiju", "-f", file, ...helmArgs(values)],
      { encoding: "utf8", stdio: "pipe" },
    );
    return parseAllDocuments(out)
      .map((d) => d.toJSON() as Manifest | null)
      .filter((m): m is Manifest => m !== null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const named = (ms: Manifest[], kind: string, name: string) =>
  ms.find((m) => m.kind === kind && m.metadata.name === name);

describe("optional alert rules (KOBE-1072)", () => {
  it("renders every group with all switches on, and none by default", () => {
    expect(render(CNPG).some((m) => m.kind === "PrometheusRule")).toBe(false);
    expect(groups(render(ALL)).map((g) => g.name)).toEqual([
      "kaiju-postgres-cpu",
      "kaiju-postgres-replication",
      "kaiju-services",
      "kaiju-model-gateway",
      "kaiju-listen",
      "kaiju-sandboxes",
      "kaiju-background",
    ]);
  });

  it("alerts when every pod of a Kaiju Deployment is unscraped, one rule per component", () => {
    const ms = render(ALL);
    const down = rulesOf(ms).filter((r) => r.alert === "KaijuServiceDown");
    expect(down.map((r) => r.labels?.component)).toEqual([
      "web",
      "server",
      "scheduler",
      "mcp-proxy",
      "egress-proxy",
      "model-gateway",
    ]);
    const server = must(
      down.find((r) => r.labels?.component === "server"),
      "server rule",
    );
    // `or vector(0)`: no target at all (every pod gone) fires too, not only up == 0.
    expect(server.expr).toBe(
      '(sum(up{namespace="kaiju",pod=~"kaiju-server-[a-z0-9]+-[a-z0-9]+"}) or vector(0)) < 1',
    );
    expect(server.for).toBe("5m");
    expect(server.labels?.severity).toBe("critical");
    const one = alert(ms, "KaijuTargetDown");
    expect(one.expr).toContain(
      "kaiju-(web|server|scheduler|mcp-proxy|egress-proxy|model-gateway)-",
    );
    expect(one.for).toBe("15m");
    expect(one.labels?.severity).toBe("warning");
  });

  it("alerts on the model gateway's 5xx share with a minimum error count, health probes excluded", () => {
    const ms = render(ALL);
    const ratio = must(
      rulesOf(ms).find((r) => r.record === "kaiju:model_gateway_5xx_ratio:rate10m"),
      "5xx ratio record",
    );
    expect(ratio.expr).toContain('pod=~"kaiju-model-gateway-[a-z0-9]+-[a-z0-9]+"');
    expect(ratio.expr).toContain('route!="/healthz"');
    expect(ratio.expr).toContain('status=~"5.."');
    const a = alert(ms, "KaijuModelGateway5xx");
    expect(a.expr).toMatch(/^kaiju:model_gateway_5xx_ratio:rate10m > 0\.05 and on \(\) .* >= 5$/);
    expect(a.for).toBe("10m");
  });

  it("alerts on the p95 LISTEN lag of the server and scheduler over 1 s", () => {
    const ms = render(ALL);
    const p95 = must(
      rulesOf(ms).find((r) => r.record === "kaiju:listen_lag_seconds:p95_10m"),
      "listen lag record",
    );
    expect(p95.expr).toContain("kaiju_listen_lag_seconds_bucket");
    expect(p95.expr).toContain('pod=~"kaiju-(server|scheduler)-[a-z0-9]+-[a-z0-9]+"');
    expect(p95.expr).toContain('listener="server"');
    expect(p95.expr).toContain("sum by (namespace, pod, le)");
    expect(alert(ms, "KaijuListenLag").expr).toBe("kaiju:listen_lag_seconds:p95_10m > 1");
  });

  it("alerts on failed sandbox starts and on wake p95 over the 20 s budget with enough wakes", () => {
    const ms = render(ALL);
    const failures = alert(ms, "KaijuSandboxStartFailures");
    expect(failures.expr).toBe(
      'sum(increase(kaiju_sandbox_wakes_total{namespace="kaiju",pod=~"kaiju-server-[a-z0-9]+-[a-z0-9]+",outcome="failed"}[30m])) >= 3',
    );
    const slow = alert(ms, "KaijuSandboxWakeSlow");
    expect(slow.expr).toMatch(
      /^kaiju:sandbox_wake_seconds:p95_1h > 20 and on \(\) .*_count.* >= 5$/,
    );
    expect(slow.for).toBe("15m");
    const p95 = must(
      rulesOf(ms).find((r) => r.record === "kaiju:sandbox_wake_seconds:p95_1h"),
      "wake p95 record",
    );
    expect(p95.expr).toContain("kaiju_sandbox_wake_duration_seconds_bucket");
  });

  it("alerts per task on background job failures of the server and scheduler (KOBE-1107)", () => {
    const a = alert(render(ALL), "KaijuBackgroundJobFailing");
    expect(a.expr).toBe(
      'sum by (task) (increase(kaiju_background_failures_total{namespace="kaiju",pod=~"kaiju-(server|scheduler)-[a-z0-9]+-[a-z0-9]+"}[1h])) >= 3',
    );
    expect(a.for).toBe("15m");
    expect(a.labels?.severity).toBe("warning");
    expect(a.annotations?.summary).toContain("{{ $labels.task }}");
    const custom = renderYaml(
      "metrics:\n  prometheusRule:\n    backgroundFailures: { failures: 10, for: 30m }\n",
      ALL,
    );
    expect(alert(custom, "KaijuBackgroundJobFailing").expr).toMatch(/>= 10$/);
    expect(alert(custom, "KaijuBackgroundJobFailing").for).toBe("30m");
    const off = render({ ...ALL, "metrics.prometheusRule.backgroundFailures.enabled": "false" });
    expect(groups(off).map((g) => g.name)).not.toContain("kaiju-background");
  });

  it("alerts on replication lag and missing standbys from CloudNativePG's exporter", () => {
    const ms = render(ALL);
    expect(alert(ms, "KaijuPostgresReplicationLag").expr).toBe(
      'max by (namespace, pod) (cnpg_pg_replication_lag{namespace="kaiju",pod=~"kaiju-pg-[0-9]+"}) > 30',
    );
    // 3 instances: the primary should stream to 2 standbys.
    expect(alert(ms, "KaijuPostgresStandbysMissing").expr).toMatch(
      /cnpg_pg_replication_streaming_replicas.*cnpg_pg_replication_in_recovery.* == 0\) < 2$/,
    );
    // A single instance has no standby to miss.
    const single = render({ ...ALL, "postgres.cnpg.instances": "1" });
    expect(rulesOf(single).some((r) => r.alert === "KaijuPostgresStandbysMissing")).toBe(false);
    expect(rulesOf(single).some((r) => r.alert === "KaijuPostgresReplicationLag")).toBe(true);
  });

  it("leaves replication out without metrics.cnpg (no exporter scraped), and Postgres groups without cnpg", () => {
    const noScrape = groups(render({ ...CNPG, ...RULE })).map((g) => g.name);
    expect(noScrape).toContain("kaiju-postgres-cpu");
    expect(noScrape).not.toContain("kaiju-postgres-replication");
    const external = groups(render(RULE)).map((g) => g.name);
    expect(external).not.toContain("kaiju-postgres-cpu");
    expect(external).toContain("kaiju-services");
  });

  it("turns each group off on its own, and refuses a rule with no group left", () => {
    const off = (g: string) => ({ [`metrics.prometheusRule.${g}.enabled`]: "false" });
    const names = groups(render({ ...ALL, ...off("listenLag"), ...off("serviceDown") })).map(
      (g) => g.name,
    );
    expect(names).not.toContain("kaiju-listen");
    expect(names).not.toContain("kaiju-services");
    expect(names).toContain("kaiju-sandboxes");
    const allOff = [
      "serviceDown",
      "modelGatewayErrors",
      "listenLag",
      "sandboxStarts",
      "postgresCpuThrottling",
      "postgresReplication",
      "backgroundFailures",
    ].reduce((acc, g) => ({ ...acc, ...off(g) }), {});
    expect(renderError({ ...ALL, ...allOff })).toMatch(/turns on no rule group/);
  });

  it("takes thresholds and durations from values", () => {
    const ms = renderYaml(
      [
        "metrics:",
        "  prometheusRule:",
        "    serviceDown: { for: 2m }",
        "    modelGatewayErrors: { ratio: 0.2, minErrors: 10 }",
        "    listenLag: { p95Seconds: 2.5 }",
        "    sandboxStarts: { failures: 5, wakeP95Seconds: 30 }",
        "    postgresReplication: { lagSeconds: 120 }",
      ].join("\n"),
      ALL,
    );
    expect(alert(ms, "KaijuServiceDown").for).toBe("2m");
    expect(alert(ms, "KaijuModelGateway5xx").expr).toMatch(/> 0\.2 and .* >= 10$/);
    expect(alert(ms, "KaijuListenLag").expr).toMatch(/> 2\.5$/);
    expect(alert(ms, "KaijuSandboxStartFailures").expr).toMatch(/>= 5$/);
    expect(alert(ms, "KaijuSandboxWakeSlow").expr).toMatch(/p95_1h > 30 /);
    expect(alert(ms, "KaijuPostgresReplicationLag").expr).toMatch(/> 120$/);
  });

  it("keeps Prometheus' own template markers in the annotations", () => {
    const a = alert(render(ALL), "KaijuListenLag");
    expect(a.annotations?.summary).toContain("{{ $labels.pod }}");
    expect(a.annotations?.summary).toContain("{{ $value | humanizeDuration }}");
  });
});

describe("CloudNativePG exporter scrape (metrics.cnpg, KOBE-1072)", () => {
  it("admits the scraper to port 9187 of the instances only, and adds a PodMonitor", () => {
    const ms = render({
      ...CNPG,
      ...MONITORING,
      "metrics.cnpg.enabled": "true",
      "metrics.serviceMonitor.enabled": "true",
    });
    const np = must(named(ms, "NetworkPolicy", "kaiju-pg-metrics"), "pg metrics policy");
    expect(np.spec.podSelector.matchLabels).toEqual({ "cnpg.io/cluster": "kaiju-pg" });
    expect(np.spec.ingress).toHaveLength(1);
    expect(np.spec.ingress[0].ports).toEqual([{ protocol: "TCP", port: 9187 }]);
    // Never a team namespace (sandboxes), as for every metrics port.
    expect(JSON.stringify(np.spec.ingress[0].from)).toContain("team-namespace");
    const pm = must(named(ms, "PodMonitor", "kaiju-pg"), "PodMonitor");
    expect(pm.spec.selector.matchLabels).toEqual({
      "cnpg.io/cluster": "kaiju-pg",
      "cnpg.io/podRole": "instance",
    });
    expect(pm.spec.podMetricsEndpoints[0].port).toBe("metrics");
  });

  it("is off by default and refused without the bundled Postgres or a scraper", () => {
    expect(named(render(CNPG), "NetworkPolicy", "kaiju-pg-metrics")).toBeUndefined();
    expect(renderError({ ...MONITORING, "metrics.cnpg.enabled": "true" })).toMatch(
      /metrics\.cnpg.*postgres\.mode=cnpg/,
    );
    expect(renderError({ ...CNPG, "metrics.cnpg.enabled": "true" })).toMatch(/metrics\.scraper/);
  });
});

describe("docs/metrics.md (KOBE-1072)", () => {
  it("documents every alert, the new recorded series, metrics.cnpg and the LISTEN lag metric", () => {
    const doc = readFileSync(METRICS_MD, "utf8");
    const ms = render(ALL);
    for (const r of rulesOf(ms)) expect(doc).toContain(r.alert ?? r.record ?? "");
    for (const name of [
      "metrics.cnpg.enabled",
      "kaiju_listen_lag_seconds",
      "cnpg_pg_replication_lag",
    ])
      expect(doc).toContain(name);
  });
});
