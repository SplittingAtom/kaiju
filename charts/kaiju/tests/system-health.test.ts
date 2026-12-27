import { describe, expect, it } from "vitest";
import { parseThresholds } from "../../../services/server/src/system-health/thresholds.js";
import { byKind, envOf, find, render, renderError, type Manifest } from "./sandbox.test-helpers.js";

// KOBE-928 (System health SH-1 ac-4; spec 6.1, decisions D1, D3, D4, D7): the checks' read-only
// grants behind their values, the thresholds override and the Prometheus egress rule.

type Rule = { apiGroups: string[]; resources: string[]; verbs: string[]; resourceNames?: string[] };

const WRITE_VERBS = ["create", "update", "patch", "delete", "deletecollection", "*"];
const rulesOf = (ms: Manifest[], kind: string, name: string): Rule[] =>
  (find(ms, kind, name)?.rules ?? []) as Rule[];
const manager = (ms: Manifest[]) =>
  byKind(ms, "ClusterRole").find((r) => r.metadata.name.endsWith("-sandbox-manager"))?.metadata
    .name as string;
const healthRules = (ms: Manifest[], kind: string, name: string) =>
  rulesOf(ms, kind, name).filter((r) => !WRITE_VERBS.some((v) => r.verbs.includes(v)));

const CNPG = { "postgres.mode": "cnpg" };
const LONGHORN = { "systemHealth.longhorn.enabled": "true" };

/** Every rule the chart renders anywhere. */
const allRules = (ms: Manifest[]) =>
  [...byKind(ms, "ClusterRole"), ...byKind(ms, "Role")].flatMap((r) =>
    ((r.rules ?? []) as Rule[]).map((rule) => ({ role: r.metadata.name, rule })),
  );

describe("System health RBAC (KOBE-928, spec 6.1)", () => {
  const ms = render({ ...CNPG, ...LONGHORN });

  it("lists Kaiju's own pods and reads the CNPG Cluster and Backups in the release namespace, read-only", () => {
    expect(rulesOf(ms, "Role", "kaiju-system-health")).toEqual([
      { apiGroups: [""], resources: ["pods"], verbs: ["list"] },
      {
        apiGroups: ["postgresql.cnpg.io"],
        resources: ["clusters"],
        verbs: ["get"],
        // The release's own Cluster only (postgres-cnpg.yaml).
        resourceNames: ["kaiju-pg"],
      },
      { apiGroups: ["postgresql.cnpg.io"], resources: ["backups"], verbs: ["list"] },
    ]);
    expect(byKind(ms, "Cluster").map((c) => c.metadata.name)).toEqual(["kaiju-pg"]);
    const binding = find(ms, "RoleBinding", "kaiju-system-health");
    expect(binding?.roleRef).toEqual({
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: "kaiju-system-health",
    });
    // The server runs the checks; the scheduler gets nothing.
    expect(binding?.subjects).toEqual([
      { kind: "ServiceAccount", name: "kaiju-server", namespace: "kaiju" },
    ]);
  });

  it("lists Longhorn volumes in Longhorn's namespace only when systemHealth.longhorn.enabled", () => {
    const role = find(ms, "Role", "kaiju-system-health-longhorn");
    expect(role?.metadata.namespace).toBe("longhorn-system");
    expect(role?.rules).toEqual([
      { apiGroups: ["longhorn.io"], resources: ["volumes"], verbs: ["list"] },
    ]);
    expect(find(ms, "RoleBinding", "kaiju-system-health-longhorn")?.subjects).toEqual([
      { kind: "ServiceAccount", name: "kaiju-server", namespace: "kaiju" },
    ]);
    const off = render(CNPG);
    expect(find(off, "Role", "kaiju-system-health-longhorn")).toBeUndefined();
    expect(find(off, "RoleBinding", "kaiju-system-health-longhorn")).toBeUndefined();
  });

  it("reads warm pools and lists workspace volumes per team namespace (the manager role), read-only", () => {
    const rules = rulesOf(ms, "ClusterRole", manager(ms));
    expect(rules).toContainEqual({
      apiGroups: ["extensions.agents.x-k8s.io"],
      resources: ["sandboxwarmpools"],
      verbs: ["get", "list"],
    });
    expect(rules).toContainEqual({
      apiGroups: [""],
      resources: ["persistentvolumeclaims"],
      verbs: ["list"],
    });
  });

  it("drops each grant with its value", () => {
    const off = render({
      ...CNPG,
      "systemHealth.rbac.releasePods": "false",
      "systemHealth.rbac.teamReads": "false",
      "systemHealth.cnpg.enabled": "false",
    });
    expect(find(off, "Role", "kaiju-system-health")).toBeUndefined();
    expect(find(off, "RoleBinding", "kaiju-system-health")).toBeUndefined();
    const rules = rulesOf(off, "ClusterRole", manager(off));
    expect(rules).not.toContainEqual(expect.objectContaining({ resources: ["sandboxwarmpools"] }));
    expect(rules.filter((r) => r.resources.includes("persistentvolumeclaims"))).toEqual([
      { apiGroups: [""], resources: ["persistentvolumeclaims"], verbs: ["get", "patch", "delete"] },
    ]);
    // External Postgres: no CNPG reads, whatever systemHealth.cnpg says.
    const external = render();
    expect(rulesOf(external, "Role", "kaiju-system-health")).toEqual([
      { apiGroups: [""], resources: ["pods"], verbs: ["list"] },
    ]);
  });

  it("adds no write verb, no nodes/proxy, no Secret read and no cluster-wide pod list (D1, D3)", () => {
    for (const { role, rule } of allRules(ms)) {
      expect(rule.resources, role).not.toContain("nodes/proxy");
      if (role.includes("system-health")) {
        expect(
          rule.verbs.some((v) => WRITE_VERBS.includes(v)),
          role,
        ).toBe(false);
        expect(rule.resources, role).not.toContain("secrets");
      }
    }
    // pods list stays namespaced: no ClusterRole bound cluster-wide lists pods.
    const clusterBound = new Set(
      byKind(ms, "ClusterRoleBinding").map((b) => (b.roleRef as { name: string }).name),
    );
    for (const r of byKind(ms, "ClusterRole")) {
      if (!clusterBound.has(r.metadata.name)) continue;
      for (const rule of (r.rules ?? []) as Rule[]) {
        expect(
          rule.resources.includes("pods") && rule.apiGroups.includes(""),
          r.metadata.name,
        ).toBe(false);
      }
    }
    // The manager role's new team-namespace reads are read-only too.
    const reads = healthRules(ms, "ClusterRole", manager(ms)).filter(
      (r) =>
        r.resources.includes("sandboxwarmpools") ||
        (r.resources.includes("persistentvolumeclaims") && r.verbs.includes("list")),
    );
    expect(reads).toHaveLength(2);
  });

  it("gives the app role no pg_read_all_stats on the bundled Cluster: migrations refuse any membership but QuickSetup's (KOBE-967, KOBE-1092)", () => {
    const cluster = byKind(ms, "Cluster")[0];
    expect(cluster?.spec.managed.roles[0].inRoles).toEqual(["kobe_quick_setup"]);
  });
});

describe("System health server settings (KOBE-928, D7)", () => {
  it("passes the thresholds override as one JSON env the server accepts", () => {
    const ms = render({
      "systemHealth.thresholds.postgres.slowMs": "500",
      "systemHealth.thresholds.background_jobs.failuresInRowRed": "5",
    });
    const env = envOf(ms, "kaiju-server");
    const json = env.find((e) => e.name === "KAIJU_SYSTEM_HEALTH_THRESHOLDS")?.value;
    expect(JSON.parse(json ?? "{}")).toEqual({
      postgres: { slowMs: 500 },
      background_jobs: { failuresInRowRed: 5 },
    });
    expect(parseThresholds(json).postgres.slowMs).toBe(500);
    // Only the server runs the checks.
    expect(envOf(ms, "kaiju-scheduler").some((e) => e.name.startsWith("KAIJU_SYSTEM_HEALTH"))).toBe(
      false,
    );
  });

  it("sets nothing by default", () => {
    const env = envOf(render(), "kaiju-server");
    expect(env.filter((e) => e.name.startsWith("KAIJU_SYSTEM_HEALTH"))).toEqual([]);
  });

  it("refuses a non-numeric threshold and a Prometheus URL that is not http(s)", () => {
    expect(renderError({ "systemHealth.thresholds.postgres.slowMs": "fast" })).toMatch(
      /systemHealth/,
    );
    expect(renderError({ "systemHealth.prometheus.url": "ftp://prom" })).toMatch(/systemHealth/);
  });

  it("names the CNPG cluster for the replica and backup checks only when its reads are on (KOBE-930)", () => {
    const name = (ms: Manifest[]) =>
      envOf(ms, "kaiju-server").find((e) => e.name === "KAIJU_SYSTEM_HEALTH_CNPG_CLUSTER")?.value;
    expect(name(render(CNPG))).toBe("kaiju-pg");
    expect(name(render({ ...CNPG, "systemHealth.cnpg.enabled": "false" }))).toBeUndefined();
    expect(name(render())).toBeUndefined();
  });

  it("names an external Postgres' volume for the pg_disk check, both parts or neither (KOBE-966)", () => {
    const vol = (ms: Manifest[]) =>
      envOf(ms, "kaiju-server").find((e) => e.name === "KAIJU_SYSTEM_HEALTH_PG_VOLUME")?.value;
    const named = {
      "systemHealth.postgresVolume.namespace": "kaiju-db",
      "systemHealth.postgresVolume.claim": "pg-data",
    };
    expect(vol(render(named))).toBe("kaiju-db/pg-data");
    expect(vol(render())).toBeUndefined();
    // The bundled cluster's volumes are found from its name: the value is not passed.
    expect(vol(render({ ...CNPG, ...named }))).toBeUndefined();
    expect(renderError({ "systemHealth.postgresVolume.claim": "pg-data" })).toMatch(
      /both namespace and claim/,
    );
    expect(renderError({ "systemHealth.postgresVolume.claim": "PG_data" })).toMatch(/systemHealth/);
  });

  it("passes the Prometheus URL and its token from the named Secret", () => {
    const env = envOf(
      render({
        "systemHealth.prometheus.url": "http://prometheus.monitoring.svc:9090",
        "systemHealth.prometheus.bearerTokenSecret": "prom-token",
      }),
      "kaiju-server",
    ) as { name: string; value?: string; valueFrom?: unknown }[];
    expect(env.find((e) => e.name === "KAIJU_SYSTEM_HEALTH_PROMETHEUS_URL")?.value).toBe(
      "http://prometheus.monitoring.svc:9090",
    );
    expect(env.find((e) => e.name === "KAIJU_SYSTEM_HEALTH_PROMETHEUS_TOKEN")?.valueFrom).toEqual({
      secretKeyRef: { name: "prom-token", key: "token" },
    });
  });
});

describe("System health test override (KOBE-931, test installs only)", () => {
  it("is off by default and on only with systemHealth.testOverrides.enabled", () => {
    const flag = (ms: Manifest[]) =>
      envOf(ms, "kaiju-server").find((e) => e.name === "KAIJU_SYSTEM_HEALTH_TEST_OVERRIDES")?.value;
    expect(flag(render())).toBeUndefined();
    expect(flag(render({ "systemHealth.testOverrides.enabled": "true" }))).toBe("true");
    expect(renderError({ "systemHealth.testOverrides.nope": "true" })).toMatch(/systemHealth/);
  });
});

describe("System health Longhorn check (KOBE-929, SH-2 ac-3)", () => {
  it("tells the server Longhorn's namespace only when systemHealth.longhorn.enabled", () => {
    const on = envOf(
      render({ ...LONGHORN, "systemHealth.longhorn.namespace": "storage-a" }),
      "kaiju-server",
    );
    expect(on.find((e) => e.name === "KAIJU_SYSTEM_HEALTH_LONGHORN_NAMESPACE")?.value).toBe(
      "storage-a",
    );
    const off = envOf(render({}), "kaiju-server");
    expect(off.some((e) => e.name === "KAIJU_SYSTEM_HEALTH_LONGHORN_NAMESPACE")).toBe(false);
  });
});

describe("System health Prometheus egress (KOBE-928, spec 5.2)", () => {
  const ON = {
    "server.networkPolicy.restrictEgress": "true",
    "server.networkPolicy.kubernetesApi.peers[0].ipBlock.cidr": "10.0.0.1/32",
    "server.networkPolicy.databasePeers[0].ipBlock.cidr": "10.1.2.3/32",
  };
  const egress = (ms: Manifest[]) =>
    find(ms, "NetworkPolicy", "kaiju-server-egress")?.spec.egress as unknown[];
  const PROM = {
    to: [
      {
        namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "monitoring" } },
        podSelector: { matchLabels: { "app.kubernetes.io/name": "prometheus" } },
      },
    ],
    ports: [{ protocol: "TCP", port: 9090 }],
  };

  it("admits the server to the given Prometheus pods on its port", () => {
    const ms = render({
      ...ON,
      "systemHealth.prometheus.url": "http://prometheus.monitoring.svc:9090",
      "systemHealth.prometheus.namespaceSelector.kubernetes\\.io/metadata\\.name": "monitoring",
      "systemHealth.prometheus.podSelector.app\\.kubernetes\\.io/name": "prometheus",
    });
    expect(egress(ms)).toContainEqual(PROM);
  });

  it("refuses a namespace selector without a pod selector (every pod there would be admitted)", () => {
    expect(
      renderError({
        ...ON,
        "systemHealth.prometheus.url": "http://prometheus.monitoring.svc:9090",
        "systemHealth.prometheus.namespaceSelector.kubernetes\\.io/metadata\\.name": "monitoring",
      }),
    ).toMatch(
      /systemHealth\.prometheus\.namespaceSelector needs systemHealth\.prometheus\.podSelector/,
    );
  });

  it("admits pods in the release namespace with a pod selector alone", () => {
    const ms = render({
      ...ON,
      "systemHealth.prometheus.url": "http://prometheus:9090",
      "systemHealth.prometheus.podSelector.app\\.kubernetes\\.io/name": "prometheus",
    });
    expect(egress(ms)).toContainEqual({
      to: [{ podSelector: { matchLabels: { "app.kubernetes.io/name": "prometheus" } } }],
      ports: [{ protocol: "TCP", port: 9090 }],
    });
  });

  it("adds no rule without a URL or without where Prometheus runs", () => {
    const base = egress(render(ON));
    expect(
      egress(
        render({
          ...ON,
          "systemHealth.prometheus.namespaceSelector.kubernetes\\.io/metadata\\.name": "monitoring",
          "systemHealth.prometheus.podSelector.app\\.kubernetes\\.io/name": "prometheus",
        }),
      ),
    ).toEqual(base);
    expect(
      egress(render({ ...ON, "systemHealth.prometheus.url": "http://prometheus:9090" })),
    ).toEqual(base);
  });
});
