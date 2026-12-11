import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

// KOBE-967: the bundled CloudNativePG Cluster's HA settings (instances spread over nodes, PDBs,
// switchover on updates, replication mode, the read Services) and the optional PgBouncer Pooler.

const CHART_DIR = fileURLToPath(new URL("..", import.meta.url));
const HELM = process.env.HELM_BIN ?? "helm";
const BASE: Record<string, string> = {
  "ingress.host": "kaiju.example.com",
  "postgres.mode": "cnpg",
  "s3.endpoint": "https://s3.example.com",
  "s3.bucket": "kaiju",
  "s3.existingSecret": "kaiju-s3",
  "smtp.host": "smtp.example.com",
  "smtp.from": "Kaiju <kaiju@example.com>",
  "global.allowGeneratedSecretsOffline": "true",
};

type Manifest = {
  kind: string;
  metadata: { name: string; labels?: Record<string, string> };
  [k: string]: any;
};

function render(valuesYaml = ""): Manifest[] {
  const dir = mkdtempSync(join(tmpdir(), "kaiju-cnpg-ha-test-"));
  try {
    const file = join(dir, "values.yaml");
    writeFileSync(file, valuesYaml);
    const args = Object.entries(BASE).flatMap(([k, v]) => ["--set", `${k}=${v}`]);
    const out = execFileSync(
      HELM,
      ["template", "kaiju", CHART_DIR, "-n", "kaiju", ...args, "-f", file],
      { encoding: "utf8", stdio: "pipe" },
    );
    return parseAllDocuments(out)
      .map((d) => d.toJSON() as Manifest | null)
      .filter((m): m is Manifest => m !== null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const clusterOf = (ms: Manifest[]) => ms.find((m) => m.kind === "Cluster");
const envOf = (ms: Manifest[], component: string) => {
  const d = ms.find(
    (m) =>
      m.kind === "Deployment" && m.metadata.labels?.["app.kubernetes.io/component"] === component,
  );
  const env = d?.spec.template.spec.containers[0].env as { name: string; value?: string }[];
  return Object.fromEntries(env.map((e) => [e.name, e.value]));
};
const policy = (ms: Manifest[], name: string) =>
  ms.find((m) => m.kind === "NetworkPolicy" && m.metadata.name === name);

describe("CloudNativePG HA defaults (KOBE-967)", () => {
  it("spreads instances over nodes, keeps the PDBs and switches over on updates", () => {
    const spec = clusterOf(render())?.spec;
    expect(spec.instances).toBe(1);
    expect(spec.affinity).toEqual({
      enablePodAntiAffinity: true,
      podAntiAffinityType: "preferred",
      topologyKey: "kubernetes.io/hostname",
    });
    expect(spec.enablePDB).toBe(true);
    expect(spec.primaryUpdateStrategy).toBe("unsupervised");
    expect(spec.primaryUpdateMethod).toBe("switchover");
    // Asynchronous by default: no synchronous section; the read Services are left alone.
    expect(spec.postgresql.synchronous).toBeUndefined();
    expect(spec.managed.services).toBeUndefined();
  });

  it("takes three instances that must sit on different nodes", () => {
    const spec = clusterOf(
      render(`
postgres:
  cnpg:
    instances: 3
    affinity:
      podAntiAffinityType: required
      nodeSelector: { kaiju.io/db: "true" }
`),
    )?.spec;
    expect(spec.instances).toBe(3);
    expect(spec.affinity).toEqual({
      enablePodAntiAffinity: true,
      podAntiAffinityType: "required",
      topologyKey: "kubernetes.io/hostname",
      nodeSelector: { "kaiju.io/db": "true" },
    });
  });

  it("renders synchronous replication when asked, with quorum and durability", () => {
    const spec = clusterOf(
      render(`
postgres:
  cnpg:
    instances: 3
    replication:
      synchronous:
        enabled: true
        number: 1
        dataDurability: preferred
`),
    )?.spec;
    expect(spec.postgresql.synchronous).toEqual({
      method: "any",
      number: 1,
      dataDurability: "preferred",
    });
  });

  it("refuses synchronous replication without a standby to wait for", () => {
    expect(() =>
      render(`
postgres:
  cnpg:
    instances: 2
    replication:
      synchronous: { enabled: true, number: 2 }
`),
    ).toThrow(/synchronous.number/);
  });

  it("can turn off the read-only Services the app never uses", () => {
    const spec = clusterOf(render("postgres:\n  cnpg:\n    readServices: false\n"))?.spec;
    expect(spec.managed.services).toEqual({ disabledDefaultServices: ["ro", "r"] });
  });

  it("always writes through the -rw Service (the current primary)", () => {
    expect(envOf(render(), "server").KAIJU_DATABASE_URL).toContain("@kaiju-pg-rw:5432/kobe");
  });
});

describe("optional PgBouncer Pooler (KOBE-967)", () => {
  it("is off by default", () => {
    expect(render().find((m) => m.kind === "Pooler")).toBeUndefined();
  });

  it("runs in session mode, carries the app connections, leaves migrations direct", () => {
    const ms = render("postgres:\n  cnpg:\n    pooler:\n      enabled: true\n");
    const pooler = ms.find((m) => m.kind === "Pooler");
    expect(pooler?.metadata.name).toBe("kaiju-pg-pooler-rw");
    expect(pooler?.spec).toMatchObject({
      cluster: { name: "kaiju-pg" },
      instances: 2,
      type: "rw",
      pgbouncer: { poolMode: "session" },
    });
    // Two instances of at most this many server connections each stay under max_connections.
    expect(Number(pooler?.spec.pgbouncer.parameters.default_pool_size)).toBe(90);
    for (const c of ["server", "scheduler", "model-gateway", "egress-proxy"]) {
      expect(envOf(ms, c).KAIJU_DATABASE_URL, c).toContain("@kaiju-pg-pooler-rw:5432/kobe");
    }
    const migrate = ms.find((m) => m.kind === "Job" && m.metadata.name.includes("migrate"));
    expect(JSON.stringify(migrate)).not.toContain("pooler");
  });

  it("refuses a transaction-mode pooler (LISTEN and session advisory locks need session mode)", () => {
    expect(() =>
      render("postgres:\n  cnpg:\n    pooler:\n      enabled: true\n      poolMode: transaction\n"),
    ).toThrow(/poolMode/);
  });

  it("lets the pooler reach Postgres and the app reach the pooler", () => {
    const ms = render(`
postgres:
  cnpg:
    pooler:
      enabled: true
server:
  networkPolicy:
    restrictEgress: true
    kubernetesApi:
      peers: [{ ipBlock: { cidr: 10.0.0.1/32 } }]
`);
    const pg = JSON.stringify(policy(ms, "kaiju-pg")?.spec.ingress);
    expect(pg).toContain('"cnpg.io/poolerName":"kaiju-pg-pooler-rw"');
    const pooler = policy(ms, "kaiju-pg-pooler");
    expect(pooler?.spec.podSelector).toEqual({
      matchLabels: { "cnpg.io/poolerName": "kaiju-pg-pooler-rw" },
    });
    expect(JSON.stringify(pooler?.spec.ingress)).toContain("model-gateway");
    for (const name of ["kaiju-server-egress", "kaiju-egress-proxy", "kaiju-model-gateway"]) {
      const egress = JSON.stringify(policy(ms, name)?.spec.egress);
      expect(egress, name).toContain('"cnpg.io/poolerName":"kaiju-pg-pooler-rw"');
    }
  });
});

describe("one-time import into a new Cluster (KOBE-967)", () => {
  it("is off by default: a plain initdb", () => {
    const spec = clusterOf(render())?.spec;
    expect(spec.bootstrap.initdb.import).toBeUndefined();
    expect(spec.externalClusters).toBeUndefined();
  });

  it("imports one database from the old server, with its password from a Secret", () => {
    const spec = clusterOf(
      render(`
postgres:
  cnpg:
    import:
      enabled: true
      host: pg.kaiju-deps.svc
      passwordSecret: { name: old-pg, key: password }
`),
    )?.spec;
    expect(spec.externalClusters).toEqual([
      {
        name: "import-source",
        connectionParameters: {
          host: "pg.kaiju-deps.svc",
          port: "5432",
          user: "postgres",
          dbname: "kobe",
          sslmode: "prefer",
        },
        password: { name: "old-pg", key: "password" },
      },
    ]);
    expect(spec.bootstrap.initdb).toMatchObject({
      database: "kobe",
      owner: "kobe_owner",
      import: {
        type: "microservice",
        databases: ["kobe"],
        source: { externalCluster: "import-source" },
      },
    });
    // pgvector exists before the dump's vector columns are restored, and after.
    expect(spec.bootstrap.initdb.import.postImportApplicationSQL[0]).toContain("vector");
  });

  it("refuses an import without a host or a password Secret", () => {
    expect(() => render("postgres:\n  cnpg:\n    import:\n      enabled: true\n")).toThrow(
      /postgres.cnpg.import/,
    );
  });
});
