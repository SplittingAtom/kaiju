import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

// The bundled CloudNativePG Cluster (KOBE-737): pgvector created on bootstrap, and the backup and
// plugins sections passed through verbatim.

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

type Manifest = { kind: string; metadata: { name: string }; [k: string]: any };

/** Renders with BASE plus a values file (YAML text), returning the Cluster. */
function cluster(valuesYaml = ""): Manifest | undefined {
  const dir = mkdtempSync(join(tmpdir(), "kaiju-cnpg-test-"));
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
      .find((m): m is Manifest => m?.kind === "Cluster");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("bundled CloudNativePG Cluster (KOBE-737)", () => {
  it("creates pgvector on bootstrap, only when the image has it", () => {
    const sql = cluster()?.spec.bootstrap.initdb.postInitApplicationSQL as string[];
    expect(sql).toHaveLength(1);
    expect(sql[0]).toContain("CREATE EXTENSION IF NOT EXISTS vector SCHEMA public");
    expect(sql[0]).toContain("FROM pg_available_extensions WHERE name = ''vector''");
    expect(cluster()?.spec.bootstrap.initdb).toMatchObject({
      database: "kobe",
      owner: "kobe_owner",
    });
  });

  it("never puts a $ in bootstrap SQL: CloudNativePG turns $$ into $ (KOBE-967, seen on 1.31)", () => {
    const initdb = cluster(
      "postgres:\n  cnpg:\n    import:\n      enabled: true\n      host: pg\n      passwordSecret: { name: p }\n",
    )?.spec.bootstrap.initdb;
    const sql = [...initdb.postInitApplicationSQL, ...initdb.import.postImportApplicationSQL];
    expect(sql.length).toBe(2);
    for (const statement of sql) expect(statement).not.toContain("$");
  });

  it("has no backup or plugins section unless set", () => {
    const spec = cluster()?.spec;
    expect(spec?.backup).toBeUndefined();
    expect(spec?.plugins).toBeUndefined();
  });

  it("passes postgres.cnpg.backup and plugins verbatim", () => {
    const spec = cluster(`
postgres:
  cnpg:
    backup:
      retentionPolicy: 30d
      barmanObjectStore:
        destinationPath: s3://kaiju-pg-backups/
        endpointURL: https://s3.example.com
        s3Credentials:
          accessKeyId: { name: pg-backup-s3, key: access-key-id }
          secretAccessKey: { name: pg-backup-s3, key: secret-access-key }
        wal:
          compression: gzip
    plugins:
      - name: barman-cloud.cloudnative-pg.io
        isWALArchiver: true
        parameters:
          barmanObjectName: kaiju-pg-store
`)?.spec;
    expect(spec?.backup).toEqual({
      retentionPolicy: "30d",
      barmanObjectStore: {
        destinationPath: "s3://kaiju-pg-backups/",
        endpointURL: "https://s3.example.com",
        s3Credentials: {
          accessKeyId: { name: "pg-backup-s3", key: "access-key-id" },
          secretAccessKey: { name: "pg-backup-s3", key: "secret-access-key" },
        },
        wal: { compression: "gzip" },
      },
    });
    expect(spec?.plugins).toEqual([
      {
        name: "barman-cloud.cloudnative-pg.io",
        isWALArchiver: true,
        parameters: { barmanObjectName: "kaiju-pg-store" },
      },
    ]);
  });

  it("refuses a backup that is not an object", () => {
    expect(() => cluster("postgres:\n  cnpg:\n    backup: daily\n")).toThrow(/backup/);
    expect(() => cluster("postgres:\n  cnpg:\n    plugins: {name: x}\n")).toThrow(/plugins/);
  });
});

describe("pg_stat_statements on the bundled Cluster (KOBE-1083)", () => {
  const ON = "postgres:\n  cnpg:\n    pgStatStatements:\n      enabled: true\n";
  const statementKeys = (parameters: Record<string, string>) =>
    Object.keys(parameters).filter((k) => k.startsWith("pg_stat_statements."));

  it("is off by default: any pg_stat_statements.* setting would load it and restart Postgres", () => {
    const spec = cluster()?.spec;
    expect(statementKeys(spec.postgresql.parameters)).toEqual([]);
    expect(spec.postgresql.shared_preload_libraries).toBeUndefined();
  });

  it("adds only its settings; CloudNativePG loads the library and creates the extension", () => {
    const off = cluster()?.spec;
    const on = cluster(ON)?.spec;
    expect(on.postgresql.parameters).toEqual({
      ...off.postgresql.parameters,
      "pg_stat_statements.max": "5000",
      "pg_stat_statements.track": "top",
      // Utility statements are stored with their literals (ALTER ROLE ... PASSWORD).
      "pg_stat_statements.track_utility": "off",
    });
    expect({ ...on, postgresql: undefined }).toEqual({ ...off, postgresql: undefined });
    expect(on.postgresql.shared_preload_libraries).toBeUndefined();
  });

  it("lets postgres.cnpg.parameters override a setting", () => {
    const parameters = cluster(
      `${ON}    parameters:\n      pg_stat_statements.max: "10000"\n      pg_stat_statements.track: null\n`,
    )?.spec.postgresql.parameters;
    expect(parameters["pg_stat_statements.max"]).toBe("10000");
    expect(parameters["pg_stat_statements.track"]).toBe("top");
    expect(parameters["pg_stat_statements.track_utility"]).toBe("off");
  });

  it("refuses a value that is not a boolean, and unknown keys", () => {
    const set = (yaml: string) => () =>
      cluster(`postgres:\n  cnpg:\n    pgStatStatements: ${yaml}\n`);
    expect(set('{ enabled: "true" }')).toThrow(/pgStatStatements/);
    expect(set("{ enable: true }")).toThrow(/pgStatStatements/);
    expect(set("true")).toThrow(/pgStatStatements/);
  });
});
