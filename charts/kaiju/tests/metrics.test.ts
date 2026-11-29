import { describe, expect, it } from "vitest";
import { byKind, find, must, render, renderError, type Manifest } from "./render.test-helpers.js";

// Prometheus metrics (KOBE-854): every Kaiju service serves /metrics on its own port; the ingress
// never routes it; one NetworkPolicy admits it from the configured scraper only and never from a
// team namespace (sandboxes); ServiceMonitor, pod annotations and the dashboard are opt-in.

const COMPONENTS = ["web", "server", "scheduler", "mcp-proxy", "egress-proxy", "model-gateway"];
const PORT = 9464;
const MONITORING = {
  "metrics.scraper.namespaceSelector.kubernetes\\.io/metadata\\.name": "monitoring",
  "metrics.scraper.podSelector.app\\.kubernetes\\.io/name": "prometheus",
};

type Labels = Record<string, string>;
type Selector = {
  matchLabels?: Labels;
  matchExpressions?: { key: string; operator: string; values?: string[] }[];
};

/** Kubernetes label selector semantics (the subset the chart uses). */
function selects(sel: Selector | undefined, labels: Labels): boolean {
  if (!sel) return true;
  for (const [k, v] of Object.entries(sel.matchLabels ?? {})) if (labels[k] !== v) return false;
  for (const e of sel.matchExpressions ?? []) {
    const has = Object.hasOwn(labels, e.key);
    if (e.operator === "Exists" && !has) return false;
    if (e.operator === "DoesNotExist" && has) return false;
    if (e.operator === "In" && !(e.values ?? []).includes(labels[e.key] ?? "\0")) return false;
    if (e.operator === "NotIn" && (e.values ?? []).includes(labels[e.key] ?? "\0")) return false;
  }
  return true;
}

interface Peer {
  podSelector?: Selector;
  namespaceSelector?: Selector;
  ipBlock?: unknown;
}

/**
 * Whether any NetworkPolicy admits `port` on a pod with `podLabels` (release namespace) from a pod
 * with `fromPod` labels in a namespace with `fromNs` labels.
 */
function admitted(
  ms: Manifest[],
  podLabels: Labels,
  port: number,
  fromNs: Labels,
  fromPod: Labels,
  fromReleaseNamespace: boolean,
): string[] {
  const hits: string[] = [];
  for (const np of byKind(ms, "NetworkPolicy")) {
    if (!(np.spec.policyTypes ?? []).includes("Ingress")) continue;
    if (!selects(np.spec.podSelector, podLabels)) continue;
    for (const rule of (np.spec.ingress ?? []) as {
      from?: Peer[];
      ports?: { port: unknown }[];
    }[]) {
      const portOk = !rule.ports || rule.ports.some((p) => p.port === port || p.port === "metrics");
      if (!portOk) continue;
      const peers = rule.from;
      const fromOk =
        !peers ||
        peers.some((p) => {
          if (p.ipBlock) return false;
          const nsOk = p.namespaceSelector
            ? selects(p.namespaceSelector, fromNs)
            : fromReleaseNamespace;
          return nsOk && selects(p.podSelector, fromPod);
        });
      if (fromOk) hits.push(np.metadata.name);
    }
  }
  return hits;
}

const podLabels = (c: string): Labels => ({
  "app.kubernetes.io/name": "kobe",
  "app.kubernetes.io/instance": "kaiju",
  "app.kubernetes.io/component": c,
});
const TEAM_NS = {
  "kubernetes.io/metadata.name": "kaiju-team-finance",
  "kobe.splittingatom.io/team-namespace": "true",
};
const SANDBOX_POD = { app: "kaiju-sandbox", "agents.x-k8s.io/sandbox": "s1" };
const deployment = (ms: Manifest[], c: string) => must(find(ms, "Deployment", `kaiju-${c}`), c);
const container = (ms: Manifest[], c: string) => deployment(ms, c).spec.template.spec.containers[0];

describe("metrics endpoints (KOBE-854 ac-2, ac-4)", () => {
  it("gives every service a metrics port, env and Service port by default", () => {
    const ms = render();
    for (const c of COMPONENTS) {
      expect(container(ms, c).ports, c).toContainEqual({ name: "metrics", containerPort: PORT });
      expect(container(ms, c).env, c).toContainEqual({
        name: "KAIJU_METRICS_PORT",
        value: String(PORT),
      });
      expect(must(find(ms, "Service", `kaiju-${c}`), c).spec.ports, c).toContainEqual({
        name: "metrics",
        port: PORT,
        targetPort: "metrics",
      });
    }
  });

  it("the ingress routes only the http port, never metrics", () => {
    const ms = render();
    const backends = byKind(ms, "Ingress").flatMap((i) =>
      (i.spec.rules ?? []).flatMap((r: any) => r.http.paths.map((p: any) => p.backend.service)),
    );
    expect(backends.length).toBeGreaterThan(0);
    for (const b of backends) expect(b.port).toEqual({ name: "http" });
  });

  it("default deny: with no scraper the metrics policy admits nobody, and no other policy names the port", () => {
    const ms = render();
    const np = must(find(ms, "NetworkPolicy", "kaiju-metrics"), "metrics policy");
    expect(np.spec.policyTypes).toEqual(["Ingress"]);
    expect(np.spec.ingress).toEqual([]);
    expect(np.spec.podSelector.matchExpressions[0].values).toEqual(COMPONENTS);
    for (const c of COMPONENTS) {
      // Every policy on these pods lists its ports, so nothing else opens the metrics port...
      for (const other of byKind(ms, "NetworkPolicy")) {
        if (!(other.spec.policyTypes ?? []).includes("Ingress")) continue;
        if (!selects(other.spec.podSelector, podLabels(c))) continue;
        for (const rule of other.spec.ingress ?? []) {
          expect(rule.ports, `${other.metadata.name} on ${c}`).toBeDefined();
        }
      }
      // ...from anywhere: the release namespace, a monitoring namespace, a team namespace.
      expect(admitted(ms, podLabels(c), PORT, {}, {}, true), c).toEqual([]);
      expect(
        admitted(
          ms,
          podLabels(c),
          PORT,
          { "kubernetes.io/metadata.name": "monitoring" },
          {},
          false,
        ),
        c,
      ).toEqual([]);
      expect(admitted(ms, podLabels(c), PORT, TEAM_NS, SANDBOX_POD, false), c).toEqual([]);
    }
    expect(byKind(ms, "ServiceMonitor")).toEqual([]);
    expect(
      deployment(ms, "server").spec.template.metadata.annotations?.["prometheus.io/scrape"],
    ).toBeUndefined();
  });

  it("admits the configured scraper and still no sandbox, even with a selector that names team namespaces", () => {
    const ms = render(MONITORING);
    const prom = { "app.kubernetes.io/name": "prometheus" };
    const monitoringNs = { "kubernetes.io/metadata.name": "monitoring" };
    for (const c of COMPONENTS) {
      expect(admitted(ms, podLabels(c), PORT, monitoringNs, prom, false), c).toEqual([
        "kaiju-metrics",
      ]);
      expect(admitted(ms, podLabels(c), PORT, monitoringNs, { app: "other" }, false), c).toEqual(
        [],
      );
      expect(admitted(ms, podLabels(c), PORT, TEAM_NS, prom, false), c).toEqual([]);
    }
    // An install that (wrongly) selects team namespaces still never admits a sandbox.
    const wrong = render({
      "metrics.scraper.namespaceSelector.kubernetes\\.io/metadata\\.name": "kaiju-team-finance",
    });
    for (const c of COMPONENTS) {
      expect(admitted(wrong, podLabels(c), PORT, TEAM_NS, SANDBOX_POD, false), c).toEqual([]);
    }
  });

  it("refuses a namespace-only selector on Kaiju's own namespace (would admit every Kaiju pod)", () => {
    expect(
      renderError({ "metrics.scraper.namespaceSelector.kubernetes\\.io/metadata\\.name": "kaiju" }),
    ).toMatch(/podSelector/);
    expect(() =>
      render({
        "metrics.scraper.namespaceSelector.kubernetes\\.io/metadata\\.name": "kaiju",
        "metrics.scraper.podSelector.app": "prom",
      }),
    ).not.toThrow();
  });

  it("a pod selector alone admits scraper pods in the release namespace only", () => {
    const ms = render({ "metrics.scraper.podSelector.app": "prom" });
    expect(admitted(ms, podLabels("server"), PORT, {}, { app: "prom" }, true)).toEqual([
      "kaiju-metrics",
    ]);
    expect(admitted(ms, podLabels("server"), PORT, TEAM_NS, { app: "prom" }, false)).toEqual([]);
  });

  it("passes the bearer token from a Secret and the team switch", () => {
    const ms = render({
      ...MONITORING,
      "metrics.bearerTokenSecret": "kaiju-metrics-token",
      "metrics.teamLabel": "true",
    });
    for (const c of COMPONENTS) {
      const env = container(ms, c).env as { name: string }[];
      expect(env, c).toContainEqual({
        name: "KAIJU_METRICS_TOKEN",
        valueFrom: { secretKeyRef: { name: "kaiju-metrics-token", key: "token" } },
      });
      expect(env, c).toContainEqual({ name: "KAIJU_METRICS_TEAM_LABEL", value: "true" });
    }
  });

  it("metrics.enabled=false removes ports, env and the policy", () => {
    const ms = render({ "metrics.enabled": "false" });
    for (const c of COMPONENTS) {
      expect(JSON.stringify(container(ms, c)), c).not.toContain("KAIJU_METRICS");
      expect(JSON.stringify(container(ms, c).ports), c).not.toContain("metrics");
    }
    expect(find(ms, "NetworkPolicy", "kaiju-metrics")).toBeUndefined();
  });

  it("refuses a port the services already use", () => {
    expect(renderError({ "metrics.port": "8080" })).toMatch(/metrics/);
  });
});

describe("scrape setups (KOBE-854 ac-4)", () => {
  it("renders a ServiceMonitor for every service's metrics port, with the bearer token", () => {
    const ms = render({
      ...MONITORING,
      "metrics.serviceMonitor.enabled": "true",
      "metrics.serviceMonitor.labels.release": "kps",
      "metrics.bearerTokenSecret": "kaiju-metrics-token",
    });
    const sm = must(find(ms, "ServiceMonitor", "kaiju"), "ServiceMonitor") as any;
    expect(sm.apiVersion).toBe("monitoring.coreos.com/v1");
    expect(sm.metadata.labels.release).toBe("kps");
    expect(sm.spec.selector.matchExpressions[0].values).toEqual(COMPONENTS);
    expect(sm.spec.namespaceSelector).toEqual({ matchNames: ["kaiju"] });
    expect(sm.spec.endpoints).toEqual([
      {
        port: "metrics",
        path: "/metrics",
        interval: "30s",
        scrapeTimeout: "10s",
        authorization: {
          type: "Bearer",
          credentials: { name: "kaiju-metrics-token", key: "token" },
        },
      },
    ]);
    expect(find(ms, "ServiceMonitor", "kaiju-bifrost")).toBeUndefined();
  });

  it("refuses a ServiceMonitor or pod annotations without a scraper selector", () => {
    expect(renderError({ "metrics.serviceMonitor.enabled": "true" })).toMatch(/metrics\.scraper/);
    expect(renderError({ "metrics.podAnnotations": "true" })).toMatch(/metrics\.scraper/);
  });

  it("adds prometheus.io annotations to every service's pods (keeping existing ones)", () => {
    const ms = render({ ...MONITORING, "metrics.podAnnotations": "true" });
    for (const c of COMPONENTS) {
      expect(deployment(ms, c).spec.template.metadata.annotations, c).toMatchObject({
        "prometheus.io/scrape": "true",
        "prometheus.io/port": String(PORT),
        "prometheus.io/path": "/metrics",
      });
    }
  });

  it("opts in to Bifrost's own /metrics: its API port for the scraper only, and a ServiceMonitor", () => {
    const off = render(MONITORING);
    const bifrost = podLabels("bifrost");
    const prom = { "app.kubernetes.io/name": "prometheus" };
    const monitoringNs = { "kubernetes.io/metadata.name": "monitoring" };
    expect(admitted(off, bifrost, 8080, monitoringNs, prom, false)).toEqual([]);
    const on = render({
      ...MONITORING,
      "metrics.bifrost.enabled": "true",
      "metrics.serviceMonitor.enabled": "true",
    });
    expect(admitted(on, bifrost, 8080, monitoringNs, prom, false)).toEqual([
      "kaiju-bifrost-metrics",
    ]);
    expect(admitted(on, bifrost, 8080, TEAM_NS, SANDBOX_POD, false)).toEqual([]);
    expect(
      (must(find(on, "ServiceMonitor", "kaiju-bifrost"), "bifrost SM") as any).spec.endpoints[0],
    ).toMatchObject({
      port: "http",
      path: "/metrics",
    });
  });

  it("ships the starter Grafana dashboard as a sidecar ConfigMap when asked", () => {
    expect(find(render(), "ConfigMap", "kaiju-grafana-dashboard")).toBeUndefined();
    const ms = render({ "metrics.grafanaDashboard.enabled": "true" });
    const cm = must(find(ms, "ConfigMap", "kaiju-grafana-dashboard"), "dashboard") as any;
    expect(cm.metadata.labels.grafana_dashboard).toBe("1");
    const dash = JSON.parse(cm.data["kaiju-overview.json"]);
    expect(dash.uid).toBe("kaiju-overview");
    expect(JSON.stringify(dash)).toContain("kaiju_runs_finished_total");
  });
});
