import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, describe, expect, inject, it } from "vitest";
import { DEFAULT_MIGRATIONS_FOLDER, runMigrations } from "./migrate.js";
import { quickSetupRoleFor } from "./roles.js";
import { testNameSuffix } from "./test-support/database.js";

const admin = new pg.Pool({ connectionString: inject("adminUrl") });
afterAll(() => admin.end());

describe("runMigrations role checks", () => {
  it("refuses to run as a superuser (FORCE RLS does not bind superusers)", async () => {
    await expect(
      runMigrations({ databaseUrl: inject("adminUrl"), appRole: inject("appRole") }),
    ).rejects.toThrow(/superuser/);
  });

  it("refuses an app role that is a member of the owner role", async () => {
    const suffix = testNameSuffix();
    const sneaky = `kaiju_sneaky_${suffix}`;
    await admin.query(
      `CREATE ROLE ${sneaky} LOGIN NOSUPERUSER NOBYPASSRLS IN ROLE ${inject("ownerRole")}`,
    );
    try {
      await expect(
        runMigrations({ databaseUrl: inject("ownerUrl"), appRole: sneaky }),
      ).rejects.toThrow(/member/);
    } finally {
      await admin.query(`DROP ROLE ${sneaky}`);
    }
  });

  it("refuses a QuickSetup role that could log in or holds another role (KOBE-1092)", async () => {
    const qs = quickSetupRoleFor(inject("appRole"));
    const run = () =>
      runMigrations({ databaseUrl: inject("ownerUrl"), appRole: inject("appRole") });
    await admin.query(`ALTER ROLE ${qs} LOGIN`);
    try {
      await expect(run()).rejects.toThrow(/QuickSetup role "[^"]+" can log in/);
    } finally {
      await admin.query(`ALTER ROLE ${qs} NOLOGIN`);
    }
    await admin.query(`GRANT ${inject("ownerRole")} TO ${qs}`);
    try {
      await expect(run()).rejects.toThrow(/QuickSetup role "[^"]+" is a member of/);
    } finally {
      await admin.query(`REVOKE ${inject("ownerRole")} FROM ${qs}`);
    }
  });

  it("without the QuickSetup role: says so, or creates it when it may (KOBE-1092)", async () => {
    const other = `kaiju_other_${testNameSuffix()}`;
    const qs = quickSetupRoleFor(other);
    const owner = inject("ownerRole");
    const notices: string[] = [];
    await admin.query(`CREATE ROLE ${other} LOGIN NOSUPERUSER NOBYPASSRLS`);
    try {
      await runMigrations({
        databaseUrl: inject("ownerUrl"),
        appRole: other,
        onNotice: (m) => notices.push(m),
      });
      expect(notices.join("\n")).toContain(`role "${qs}" does not exist`);
      await admin.query(`ALTER ROLE ${owner} CREATEROLE`);
      try {
        await runMigrations({ databaseUrl: inject("ownerUrl"), appRole: other });
      } finally {
        await admin.query(`ALTER ROLE ${owner} NOCREATEROLE`);
      }
      const { rows } = await admin.query<{ login: boolean; may_set: boolean; grants: number }>(
        `SELECT r.rolcanlogin AS login, pg_has_role($2, r.oid, 'SET') AS may_set,
                (SELECT count(*)::int FROM information_schema.role_table_grants
                  WHERE grantee = r.rolname AND table_name = 'team_skills') AS grants
           FROM pg_roles r WHERE r.rolname = $1`,
        [qs, other],
      );
      expect(rows).toEqual([{ login: false, may_set: true, grants: 4 }]);
    } finally {
      for (const role of [qs, other]) {
        await admin.query(`DO $$ BEGIN IF to_regrole('${role}') IS NOT NULL THEN
          EXECUTE 'DROP OWNED BY ${role}'; EXECUTE 'DROP ROLE ${role}'; END IF; END $$`);
      }
    }
  });

  it("refuses to use the app role itself for migrations", async () => {
    await expect(
      runMigrations({ databaseUrl: inject("appUrl"), appRole: inject("appRole") }),
    ).rejects.toThrow(/owner role, not the app role/);
  });

  it("lets the app role connect when the database does not let PUBLIC (CloudNativePG 1.31, KOBE-967)", async () => {
    const db = new URL(inject("ownerUrl")).pathname.slice(1);
    const canConnect = async () =>
      (
        await admin.query<{ ok: boolean }>(
          "SELECT has_database_privilege($1, $2, 'CONNECT') AS ok",
          [inject("appRole"), db],
        )
      ).rows[0]?.ok;
    await admin.query(`REVOKE CONNECT ON DATABASE "${db}" FROM PUBLIC`);
    await admin.query(`REVOKE CONNECT ON DATABASE "${db}" FROM ${inject("appRole")}`);
    try {
      expect(await canConnect()).toBe(false);
      await runMigrations({ databaseUrl: inject("ownerUrl"), appRole: inject("appRole") });
      expect(await canConnect()).toBe(true);
    } finally {
      await admin.query(`GRANT CONNECT ON DATABASE "${db}" TO PUBLIC`);
    }
  });

  it("is idempotent when re-run as the owner", async () => {
    await expect(
      runMigrations({ databaseUrl: inject("ownerUrl"), appRole: inject("appRole") }),
    ).resolves.toBeUndefined();
  });

  it("reports the notices migrations raise (upgrade notes in the Job log)", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "kaiju-migrations-"));
    try {
      await cp(DEFAULT_MIGRATIONS_FOLDER, dir, { recursive: true });
      const journalPath = path.join(dir, "meta", "_journal.json");
      const journal = JSON.parse(await readFile(journalPath, "utf8")) as {
        entries: { idx: number; when: number; tag: string }[];
      };
      const last = journal.entries.at(-1);
      const tag = "9999_notice_probe";
      journal.entries.push({
        ...(last as object),
        idx: (last?.idx ?? 0) + 1,
        when: (last?.when ?? 0) + 1,
        tag,
      } as never);
      await writeFile(journalPath, JSON.stringify(journal));
      await writeFile(
        path.join(dir, `${tag}.sql`),
        "DO $$ BEGIN RAISE NOTICE 'kaiju: probe notice'; END $$;",
      );
      const notices: string[] = [];
      await runMigrations({
        databaseUrl: inject("ownerUrl"),
        appRole: inject("appRole"),
        migrationsFolder: dir,
        onNotice: (message) => notices.push(message),
      });
      expect(notices).toContain("kaiju: probe notice");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
