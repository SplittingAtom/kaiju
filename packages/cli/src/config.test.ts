import { describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import {
  USAGE,
  adoptEnv,
  keyFileWarning,
  parseCommand,
  readBackupKey,
  tlsWarning,
} from "./config.js";

const S3 = {
  KAIJU_S3_ENDPOINT: "https://s3.example.com",
  KAIJU_S3_BUCKET: "kaiju",
  KAIJU_S3_ACCESS_KEY_ID: "AKIA",
  KAIJU_S3_SECRET_ACCESS_KEY: "very-secret-value",
};
const KEY = randomBytes(32);
const KEY_ENV = { KAIJU_BACKUP_KEY: KEY.toString("base64") };
const BACKUP_URL = "postgres://kobe_backup:pw@db/kaiju";
const OWNER_URL = "postgres://kobe_owner:pw@db/kaiju";

describe("parseCommand", () => {
  it("parses backup with object storage", () => {
    const cmd = parseCommand(["backup", "--out", "/b/1"], {
      KAIJU_BACKUP_DATABASE_URL: BACKUP_URL,
      ...S3,
      ...KEY_ENV,
    });
    expect(cmd).toMatchObject({
      command: "backup",
      out: "/b/1",
      databaseUrl: BACKUP_URL,
      s3: { bucket: "kaiju", endpoint: "https://s3.example.com", region: "us-east-1", prefix: "" },
    });
  });

  it("requires object storage for backup unless --no-objects", () => {
    expect(() =>
      parseCommand(["backup", "--out", "/b/1"], {
        KAIJU_BACKUP_DATABASE_URL: BACKUP_URL,
        ...KEY_ENV,
      }),
    ).toThrow(/KAIJU_S3_BUCKET.*--no-objects/);
    const cmd = parseCommand(["backup", "--out", "/b/1", "--no-objects"], {
      KAIJU_BACKUP_DATABASE_URL: BACKUP_URL,
      ...KEY_ENV,
    });
    expect(cmd).toMatchObject({ command: "backup", s3: null });
  });

  it("parses --operator and --expect-audit-head, and rejects malformed ones", () => {
    const env = { KAIJU_DB_MIGRATE_URL: OWNER_URL, ...S3, ...KEY_ENV };
    const hash = "c".repeat(64);
    const cmd = parseCommand(
      ["restore", "--from", "/b", "--operator", "ops.jane", "--expect-audit-head", `42:${hash}`],
      env,
    );
    expect(cmd).toMatchObject({ operator: "ops.jane", expectAuditHead: { seq: 42, hash } });
    expect(() =>
      parseCommand(["restore", "--from", "/b", "--expect-audit-head", "42"], env),
    ).toThrow(/expect-audit-head/);
    expect(() => parseCommand(["restore", "--from", "/b", "--operator", "bad name!"], env)).toThrow(
      /operator/,
    );
  });

  it("parses restore with the owner URL", () => {
    const cmd = parseCommand(["restore", "--from", "/b/1", "--allow-object-mismatch"], {
      KAIJU_DB_MIGRATE_URL: OWNER_URL,
      ...S3,
      ...KEY_ENV,
    });
    expect(cmd).toMatchObject({
      command: "restore",
      from: "/b/1",
      databaseUrl: OWNER_URL,
      allowObjectMismatch: true,
      skipObjects: false,
    });
    expect("key" in cmd && cmd.key.equals(KEY)).toBe(true);
  });

  it("restore --no-objects skips object storage even when configured", () => {
    const cmd = parseCommand(["restore", "--from", "/b", "--no-objects"], {
      KAIJU_DB_MIGRATE_URL: OWNER_URL,
      ...S3,
      ...KEY_ENV,
    });
    expect(cmd).toMatchObject({ s3: null, skipObjects: true, tmpDir: undefined });
    const withTmp = parseCommand(["restore", "--from", "/b"], {
      KAIJU_DB_MIGRATE_URL: OWNER_URL,
      KAIJU_TMPDIR: "/dev/shm",
      ...KEY_ENV,
    });
    expect(withTmp).toMatchObject({ tmpDir: "/dev/shm" });
  });

  it("refuses a password in the query string", () => {
    expect(() =>
      parseCommand(["restore", "--from", "/b"], {
        KAIJU_DB_MIGRATE_URL: "postgres://u@db/kaiju?password=pw",
        ...KEY_ENV,
      }),
    ).toThrow(/not in \?password=/);
  });

  it("explains missing settings without echoing secret values", () => {
    let message = "";
    try {
      parseCommand(["restore", "--from", "/b"], { ...S3, KAIJU_DB_MIGRATE_URL: "mysql://x" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/KAIJU_DB_MIGRATE_URL/);
    expect(message).not.toContain("very-secret-value");
  });

  it("refuses credentials inside the S3 endpoint (they would land in the manifest)", () => {
    expect(() =>
      parseCommand(["backup", "--out", "/b"], {
        ...S3,
        KAIJU_S3_ENDPOINT: "https://key:secret@s3.example.com",
        KAIJU_BACKUP_DATABASE_URL: BACKUP_URL,
        ...KEY_ENV,
      }),
    ).toThrow(/KAIJU_S3_ENDPOINT: must not contain credentials/);
  });

  it("rejects unknown commands and missing paths with usage", () => {
    expect(() => parseCommand(["frobnicate"], {})).toThrow(/Usage/);
    expect(() => parseCommand(["backup"], { KAIJU_BACKUP_DATABASE_URL: BACKUP_URL })).toThrow(
      /--out/,
    );
    expect(() => parseCommand(["restore", "--from", "/b", "--bogus"], {})).toThrow(/bogus/);
  });
});

describe("readBackupKey", () => {
  const never = (): string => {
    throw new Error("unexpected read");
  };

  it("reads the key from a file or the environment", () => {
    expect(
      readBackupKey({ KAIJU_BACKUP_KEY_FILE: "/k" }, () => KEY.toString("hex")).equals(KEY),
    ).toBe(true);
    expect(readBackupKey(KEY_ENV, never).equals(KEY)).toBe(true);
  });

  it("requires exactly one source, and never echoes the key", () => {
    expect(() => readBackupKey({}, never)).toThrow(/always encrypted and signed/);
    expect(() => readBackupKey({ ...KEY_ENV, KAIJU_BACKUP_KEY_FILE: "/k" }, never)).toThrow(
      /not both/,
    );
    expect(() => readBackupKey({ KAIJU_BACKUP_KEY_FILE: "/missing" }, never)).toThrow(
      /could not be read/,
    );
    let message = "";
    try {
      readBackupKey({ KAIJU_BACKUP_KEY: "dG9vLXNob3J0" }, never);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/at least 32 bytes/);
    expect(message).not.toContain("dG9vLXNob3J0");
  });
});

describe("tlsWarning", () => {
  it("is quiet for local connections and TLS-required remote ones", () => {
    expect(tlsWarning("postgres://u:p@localhost:5432/kaiju")).toBeNull();
    expect(tlsWarning("postgres://u:p@127.0.0.1/kaiju")).toBeNull();
    expect(tlsWarning("postgres://u:p@db.example/kaiju?sslmode=verify-full")).toBeNull();
  });

  it("warns for a remote host without required TLS", () => {
    expect(tlsWarning("postgres://u:p@db.example/kaiju")).toMatch(/db.example.*sslmode=require/);
    expect(tlsWarning("postgres://u:p@db.example/kaiju?sslmode=prefer")).toMatch(/WARNING/);
  });
});

describe("keyFileWarning", () => {
  it("warns when the key file is group or world readable", () => {
    expect(keyFileWarning({ KAIJU_BACKUP_KEY_FILE: "/k" }, () => 0o100600)).toBeNull();
    expect(keyFileWarning({ KAIJU_BACKUP_KEY_FILE: "/k" }, () => 0o100644)).toMatch(
      /mode 644.*chmod 600/,
    );
    expect(keyFileWarning({ KAIJU_BACKUP_KEY_FILE: "/k" }, () => 0o100640)).toMatch(/WARNING/);
    expect(keyFileWarning(KEY_ENV, () => 0o100644)).toBeNull();
  });
});

describe("parseCommand: projects restricted (KOBE-587)", () => {
  it("reads the backup role's URL and needs no backup key or object storage", () => {
    expect(
      parseCommand(["projects", "restricted"], { KAIJU_BACKUP_DATABASE_URL: BACKUP_URL }),
    ).toEqual({ command: "projects-restricted", databaseUrl: BACKUP_URL, json: false });
    expect(
      parseCommand(["projects", "restricted", "--json"], { KAIJU_BACKUP_DATABASE_URL: BACKUP_URL }),
    ).toMatchObject({ json: true });
  });

  it("refuses a missing URL, another subcommand and unknown flags", () => {
    expect(() => parseCommand(["projects", "restricted"], {})).toThrow(/KAIJU_BACKUP_DATABASE_URL/);
    expect(() =>
      parseCommand(["projects", "list"], { KAIJU_BACKUP_DATABASE_URL: BACKUP_URL }),
    ).toThrow(/projects restricted/);
    expect(() =>
      parseCommand(["projects", "restricted", "--force"], {
        KAIJU_BACKUP_DATABASE_URL: BACKUP_URL,
      }),
    ).toThrow(/force/);
  });
});

describe("parseCommand: sso allow-local-sign-in (KOBE-774)", () => {
  it("reads the owner role's URL and an optional operator", () => {
    expect(
      parseCommand(["sso", "allow-local-sign-in"], { KAIJU_DB_MIGRATE_URL: OWNER_URL }),
    ).toEqual({ command: "sso-allow-local-sign-in", databaseUrl: OWNER_URL, operator: undefined });
    expect(
      parseCommand(["sso", "allow-local-sign-in", "--operator", "ops@corp"], {
        KAIJU_DB_MIGRATE_URL: OWNER_URL,
      }),
    ).toMatchObject({ operator: "ops@corp" });
  });

  it("refuses a missing URL, another subcommand and a bad operator", () => {
    expect(() => parseCommand(["sso", "allow-local-sign-in"], {})).toThrow(/KAIJU_DB_MIGRATE_URL/);
    expect(() => parseCommand(["sso", "off"], { KAIJU_DB_MIGRATE_URL: OWNER_URL })).toThrow(
      /sso allow-local-sign-in/,
    );
    expect(() =>
      parseCommand(["sso", "allow-local-sign-in", "--operator", "a b"], {
        KAIJU_DB_MIGRATE_URL: OWNER_URL,
      }),
    ).toThrow(/--operator/);
  });
});

describe("parseCommand: workspace deletion-status and deletion-resume (KOBE-797)", () => {
  const API = {
    KAIJU_PUBLIC_URL: "https://kaiju.example.com",
    KAIJU_SESSION_TOKEN: "t".repeat(40),
  };
  const api = {
    url: "https://kaiju.example.com",
    apiUrl: "https://kaiju.example.com",
    sessionToken: "t".repeat(40),
  };

  it("parses deletion-status with and without a workspace, and deletion-resume", () => {
    expect(parseCommand(["workspace", "deletion-status"], API)).toEqual({
      command: "workspace-deletion-status",
      target: undefined,
      json: false,
      all: false,
      api,
    });
    expect(parseCommand(["workspace", "deletion-status", "finance", "--json"], API)).toEqual({
      command: "workspace-deletion-status",
      target: "finance",
      json: true,
      all: false,
      api,
    });
    expect(parseCommand(["workspace", "deletion-status", "--all"], API)).toMatchObject({
      all: true,
    });
    expect(parseCommand(["workspace", "deletion-resume", "finance"], API)).toEqual({
      command: "workspace-deletion-resume",
      target: "finance",
      api,
    });
  });

  it("takes --insecure-http only as an explicit opt-in for a plain-http site (review L2)", () => {
    const http = { ...API, KAIJU_PUBLIC_URL: "http://kaiju.example.com" };
    expect(() => parseCommand(["workspace", "deletion-status"], http)).toThrow(/--insecure-http/);
    for (const argv of [
      ["workspace", "deletion-status", "--insecure-http"],
      ["workspace", "deletion-resume", "finance", "--insecure-http"],
    ]) {
      expect(parseCommand(argv, http)).toMatchObject({
        api: { apiUrl: "http://kaiju.example.com" },
      });
    }
  });

  it("needs the site's URL and a session, and one workspace to resume", () => {
    expect(() => parseCommand(["workspace", "deletion-status"], {})).toThrow(/KAIJU_PUBLIC_URL/);
    expect(() => parseCommand(["workspace", "deletion-resume"], API)).toThrow(
      /deletion-resume needs/,
    );
    expect(() => parseCommand(["workspace", "deletion-resume", "a", "b"], API)).toThrow(
      /deletion-resume needs/,
    );
    expect(() => parseCommand(["workspace", "deletion-status", "Bad Slug!"], API)).toThrow(
      /slug or id/,
    );
  });

  it("has no command to request, approve, deny, withdraw or cancel a deletion (ac-2)", () => {
    for (const sub of [
      "delete",
      "deletion-request",
      "deletion-approve",
      "deletion-deny",
      "deletion-withdraw",
      "deletion-cancel",
      "deletion-confirm",
      "deactivate",
    ]) {
      expect(() => parseCommand(["workspace", sub, "finance"], API), sub).toThrow(
        /workspace deletion-status|workspace deletion-resume/,
      );
    }
    expect(() =>
      parseCommand(["workspace", "deletion-resume", "finance", "--deactivate-members"], API),
    ).toThrow(/Unknown option/);
    const workspaceLines = USAGE.split("\n").filter((l) => /kaiju workspace/.test(l));
    expect(workspaceLines.map((l) => l.trim().split(/\s+/)[2])).toEqual([
      "deletion-status",
      "deletion-resume",
    ]);
    expect(USAGE).not.toMatch(/approve|deletion-cancel|deletion-request/);
  });
});

describe("old KOBE_* names for one release (KOBE-748)", () => {
  it("runs with only the old names and warns once, naming them without values", () => {
    const log = vi.fn();
    const env: Record<string, string | undefined> = {
      KOBE_BACKUP_DATABASE_URL: BACKUP_URL,
      KOBE_BACKUP_KEY: KEY.toString("base64"),
      USER: "op",
    };
    adoptEnv(env, log);
    expect(env).toEqual({
      KAIJU_BACKUP_DATABASE_URL: BACKUP_URL,
      KAIJU_BACKUP_KEY: KEY.toString("base64"),
      USER: "op",
    });
    expect(parseCommand(["backup", "--out", "/b/1", "--no-objects"], env)).toMatchObject({
      databaseUrl: BACKUP_URL,
    });
    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).toMatch(/^warning: /);
    expect(line).toContain("KOBE_BACKUP_DATABASE_URL → KAIJU_BACKUP_DATABASE_URL");
    expect(line).not.toContain(KEY.toString("base64"));
    expect(line).not.toContain("pw@");
  });

  it("the new name wins when both are set, and the warning names the conflict", () => {
    const log = vi.fn();
    const env: Record<string, string | undefined> = {
      KAIJU_BACKUP_DATABASE_URL: BACKUP_URL,
      KOBE_BACKUP_DATABASE_URL: OWNER_URL,
      ...KEY_ENV,
    };
    adoptEnv(env, log);
    expect(parseCommand(["backup", "--out", "/b/1", "--no-objects"], env)).toMatchObject({
      databaseUrl: BACKUP_URL,
    });
    expect(String(log.mock.calls[0]?.[0])).toContain(
      "KOBE_BACKUP_DATABASE_URL (KAIJU_BACKUP_DATABASE_URL is used)",
    );
  });

  it("says nothing with the new names only", () => {
    const log = vi.fn();
    adoptEnv({ ...KEY_ENV }, log);
    expect(log).not.toHaveBeenCalled();
  });
});
