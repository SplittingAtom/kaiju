import { randomUUID } from "node:crypto";
import pg from "pg";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuTx } from "./client.js";
import { QuickSetupRoleError, SKILLS_SETUP_MODE_KEY, withQuickSetupTeam } from "./quick-setup.js";
import { quickSetupRoleFor } from "./roles.js";
import { siteSettings, teams } from "./schema/index.js";
import { TEAM_TABLES, USER_TABLES } from "./tenancy.js";
import {
  QUICK_SETUP_COLUMN_GRANTS,
  QUICK_SETUP_SITE_WIDE_GRANTS,
  QUICK_SETUP_TEAM_TABLES,
  quickSetupPrivilegesFor,
} from "./tenancy/quick-setup-role.js";

/**
 * The QuickSetup role (KOBE-1092, review CR-2; Chris 2026-12-24): every Workspace visit runs under
 * a NOLOGIN role granted only the KOBE-993 exception's tables, so Postgres refuses any other table
 * (permission denied), and the team policies still apply.
 */
const appRole = inject("appRole");
const role = quickSetupRoleFor(appRole);
const app = createDb(inject("appUrl"), { max: 2 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });

const visited = randomUUID();
const neighbour = randomUUID();
const [inVisited, inNeighbour] = [randomUUID(), randomUUID()];

beforeAll(async () => {
  await admin.connect();
  const cols = await admin.query<{ t: string; c: string }>(
    `SELECT DISTINCT ON (table_name) table_name AS t, column_name AS c
       FROM information_schema.columns WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position`,
  );
  for (const r of cols.rows) columnOf.set(r.t, r.c);
  for (const id of [visited, neighbour])
    await app.db.insert(teams).values({ id, slug: `qsr-${id.slice(0, 8)}`, name: `QSR ${id}` });
  await admin.query(`INSERT INTO users (id, email, name) VALUES ($1, $3, 'A'), ($2, $4, 'B')`, [
    inVisited,
    inNeighbour,
    `a-${inVisited}@qsr.test`,
    `b-${inNeighbour}@qsr.test`,
  ]);
  await admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member'), ($3, $4, 'member')`,
    [visited, inVisited, neighbour, inNeighbour],
  );
});
afterAll(async () => {
  await app.db.delete(siteSettings).where(sql`${siteSettings.key} = ${SKILLS_SETUP_MODE_KEY}`);
  await admin.end();
  await app.close();
});
beforeEach(async () => {
  await app.db.delete(siteSettings).where(sql`${siteSettings.key} = ${SKILLS_SETUP_MODE_KEY}`);
  await app.db
    .insert(siteSettings)
    .values({ key: SKILLS_SETUP_MODE_KEY, value: new Date(Date.now() + 86_400_000).toISOString() });
});

const visit = <T>(fn: (tx: KaijuTx) => Promise<T>) =>
  withQuickSetupTeam(app.db, visited, "test", (tx) => fn(tx));

/** Runs `text` in a savepoint; resolves to the Postgres error code, or "ok". */
async function attempt(tx: KaijuTx, text: string): Promise<string> {
  try {
    await tx.transaction((sp) => sp.execute(sql.raw(text)));
    return "ok";
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.code ?? e.cause?.code ?? String(err);
  }
}

/** A column of each public table (read as the superuser), for UPDATE and INSERT probes. */
const columnOf = new Map<string, string>();

/** A statement needing `privilege` on `table` (and nothing else) that touches no row. */
function probe(table: string, privilege: string): string {
  const t = `public."${table}"`;
  const c = `"${columnOf.get(table) ?? "id"}"`;
  switch (privilege) {
    case "SELECT":
      return `SELECT 1 FROM ${t} LIMIT 0`;
    case "INSERT":
      return `INSERT INTO ${t} (${c}) SELECT NULL WHERE false`;
    case "UPDATE":
      return `UPDATE ${t} SET ${c} = NULL WHERE false`;
    default:
      return `DELETE FROM ${t} WHERE false`;
  }
}

const byKey = <T extends object>(rows: T[]) =>
  [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

describe("the QuickSetup role (KOBE-1092)", () => {
  it("is NOLOGIN, not superuser, cannot bypass RLS, owns nothing, is a member of nothing", async () => {
    const { rows } = await admin.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolbypassrls: boolean;
      owned: number;
      member_of: number;
      app_may_set: boolean;
    }>(
      `SELECT r.rolcanlogin, r.rolsuper, r.rolbypassrls,
              (SELECT count(*)::int FROM pg_class c WHERE c.relowner = r.oid) AS owned,
              (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS member_of,
              pg_has_role($2, r.oid, 'SET') AS app_may_set
         FROM pg_roles r WHERE r.rolname = $1`,
      [role, appRole],
    );
    expect(rows).toEqual([
      {
        rolcanlogin: false,
        rolsuper: false,
        rolbypassrls: false,
        owned: 0,
        member_of: 0,
        app_may_set: true,
      },
    ]);
  });

  it("holds exactly the registry's table and column privileges", async () => {
    const tables = await admin.query<{ table: string; privilege: string }>(
      `SELECT table_name AS table, privilege_type AS privilege
         FROM information_schema.role_table_grants
        WHERE grantee = $1 AND table_schema = 'public'`,
      [role],
    );
    const expected = [
      ...QUICK_SETUP_TEAM_TABLES.flatMap((t) =>
        (quickSetupPrivilegesFor(t) ?? []).map((privilege) => ({ table: t, privilege })),
      ),
      ...Object.entries(QUICK_SETUP_SITE_WIDE_GRANTS).flatMap(([table, ps]) =>
        ps.map((privilege) => ({ table, privilege })),
      ),
    ];
    expect(byKey(tables.rows)).toEqual(byKey(expected));
    const columns = await admin.query<{ table: string; column: string; privilege: string }>(
      `SELECT c.relname AS table, a.attname AS column, p.privilege_type AS privilege
         FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
         CROSS JOIN LATERAL aclexplode(a.attacl) p
        WHERE p.grantee = (SELECT oid FROM pg_roles WHERE rolname = $1)`,
      [role],
    );
    expect(byKey(columns.rows)).toEqual(
      byKey(
        Object.entries(QUICK_SETUP_COLUMN_GRANTS).flatMap(([table, grants]) =>
          Object.entries(grants).flatMap(([privilege, cols]) =>
            (cols as readonly string[]).map((column) => ({ table, column, privilege })),
          ),
        ),
      ),
    );
  });

  it("holds nothing the app role does not (so membership gives the app role nothing new)", async () => {
    const { rows } = await admin.query<{ what: string }>(
      `WITH qs AS MATERIALIZED (
         SELECT c.oid AS rel, c.relname AS t, NULL::name AS col, p.privilege_type AS priv
           FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) p
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
            AND p.grantee = $1::regrole
         UNION ALL
         SELECT a.attrelid, a.attrelid::regclass::text, a.attname, p.privilege_type
           FROM pg_attribute a CROSS JOIN LATERAL aclexplode(a.attacl) p
          WHERE p.grantee = $1::regrole)
       SELECT t || coalesce('.' || col, '') || ' ' || priv AS what FROM qs
        WHERE NOT CASE WHEN col IS NULL THEN has_table_privilege($2, rel, priv)
                       ELSE has_column_privilege($2, rel, col, priv) END`,
      [role, appRole],
    );
    expect(rows).toEqual([]);
  });

  it("runs the visit as the role, and the pool's next transaction as the app role", async () => {
    const who = await visit(async (tx) => {
      const r = await tx.execute<{ u: string }>(sql`SELECT current_user AS u`);
      return r.rows[0]?.u;
    });
    expect(who).toBe(role);
    const after = await app.db.execute<{ u: string }>(sql`SELECT current_user AS u`);
    expect(after.rows[0]?.u).toBe(appRole);
  });

  it("may do every QuickSetup operation on its tables", async () => {
    const codes = await visit(async (tx) => {
      const out: Record<string, string> = {};
      for (const t of QUICK_SETUP_TEAM_TABLES)
        for (const p of ["SELECT", "INSERT", "UPDATE", "DELETE"])
          out[`${t} ${p}`] = await attempt(tx, probe(t, p));
      for (const [t, ps] of Object.entries(QUICK_SETUP_SITE_WIDE_GRANTS))
        for (const p of ps) out[`${t} ${p}`] = await attempt(tx, probe(t, p));
      out["team_members ids and roles"] = await attempt(
        tx,
        `SELECT team_id, user_id, role FROM team_members LIMIT 0`,
      );
      return out;
    });
    expect(Object.entries(codes).filter(([, c]) => c !== "ok")).toEqual([]);
  });

  it("is refused (permission denied) on every other Workspace and user table", async () => {
    const allowed = new Set<string>(QUICK_SETUP_TEAM_TABLES);
    const others = [...TEAM_TABLES, ...USER_TABLES].filter(
      (t) => !allowed.has(t) && t !== "team_members",
    );
    expect(others).toEqual(
      expect.arrayContaining(["threads", "files", "memory_docs", "member_connector_credentials"]),
    );
    const codes = await visit(async (tx) => {
      const out: Record<string, string> = {};
      for (const t of others) out[t] = await attempt(tx, probe(t, "SELECT"));
      for (const t of ["threads", "files", "memory_docs"])
        for (const p of ["INSERT", "UPDATE", "DELETE"])
          out[`${t} ${p}`] = await attempt(tx, probe(t, p));
      return out;
    });
    expect(Object.entries(codes).filter(([, c]) => c !== "42501")).toEqual([]);
  });

  it("reads team_members' ids and roles only, and never writes them", async () => {
    const codes = await visit(async (tx) => ({
      star: await attempt(tx, `SELECT * FROM team_members LIMIT 0`),
      other: await attempt(tx, `SELECT created_at FROM team_members LIMIT 0`),
      insert: await attempt(tx, probe("team_members", "INSERT")),
      update: await attempt(tx, probe("team_members", "UPDATE")),
      delete: await attempt(tx, probe("team_members", "DELETE")),
    }));
    expect(codes).toEqual({
      star: "42501",
      other: "42501",
      insert: "42501",
      update: "42501",
      delete: "42501",
    });
  });

  it("writes the audit log but cannot read it, and reads no other site table", async () => {
    const codes = await visit(async (tx) => ({
      read: await attempt(tx, `SELECT action, target, team_id FROM audit_log LIMIT 0`),
      users: await attempt(tx, `SELECT 1 FROM users LIMIT 0`),
      sessions: await attempt(tx, `SELECT 1 FROM sessions LIMIT 0`),
      settings: await attempt(tx, `SELECT 1 FROM site_settings LIMIT 0`),
    }));
    expect(codes).toEqual({ read: "42501", users: "42501", sessions: "42501", settings: "42501" });
  });

  it("is still held to the team policies: only the visited Workspace's rows", async () => {
    const seen = await visit(async (tx) => {
      const r = await tx.execute<{ user_id: string }>(sql`SELECT user_id FROM team_members`);
      return r.rows.map((x) => x.user_id);
    });
    expect(seen).toContain(inVisited);
    expect(seen).not.toContain(inNeighbour);
  });

  it("is refused when the app role may not switch to the role", async () => {
    await admin.query(`REVOKE ${role} FROM ${appRole}`);
    try {
      await expect(visit(async () => 1)).rejects.toBeInstanceOf(QuickSetupRoleError);
    } finally {
      await admin.query(`GRANT ${role} TO ${appRole} WITH INHERIT FALSE, SET TRUE`);
    }
    expect(await visit(async () => 1)).toBe(1);
  });
});
