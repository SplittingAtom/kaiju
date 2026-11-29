import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import {
  DELETION_PLAN,
  SAME_STATEMENT_EDGES,
  SITE_REFERENCE_PLAN,
  deletionPosition,
  deletionRoot,
  deletionSequence,
} from "./deletion-plan.js";
import { quoteIdent } from "./roles.js";
import { teams } from "./schema/index.js";
import { TEAM_TABLES, isTeamTable, type TeamTable } from "./tenancy.js";
import { PROBE_FIXTURES } from "./testing/probe-fixtures/index.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-792 (DW-5, spec delete-workspace §5.7, D8, ac-2): the deletion plan against the live
 * schema. The FK graph comes from pg_constraint: a parent may be deleted before a child only when
 * the key cascades (or sets null); a `purged-by` table must really be removed by its purger's
 * cascade; a hold-copy trigger must not write into a table the plan already emptied. Then the plan
 * is run, table by table as the app role, on a Workspace seeded with every probe fixture.
 */
interface Fk {
  child: string;
  parent: string;
  /** confdeltype: a no action, r restrict, c cascade, n set null, d set default. */
  action: string;
  deferrable: boolean;
  /** Every referencing column is NOT NULL (so a cascade reaches every row). */
  notNull: boolean;
  name: string;
}

let admin: pg.Client;
let fks: Fk[] = [];

beforeAll(async () => {
  admin = new pg.Client({ connectionString: inject("adminUrl") });
  await admin.connect();
  const { rows } = await admin.query<Fk>(
    `SELECT cl.relname AS child, pc.relname AS parent, con.confdeltype AS action,
            con.condeferrable AS deferrable, con.conname AS name,
            bool_and(a.attnotnull) AS "notNull"
       FROM pg_constraint con
       JOIN pg_class cl ON cl.oid = con.conrelid
       JOIN pg_class pc ON pc.oid = con.confrelid
       JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = ANY (con.conkey)
      WHERE con.contype = 'f' AND cl.relnamespace = 'public'::regnamespace
      GROUP BY 1, 2, 3, 4, 5`,
  );
  fks = rows;
});

afterAll(async () => {
  await admin.end();
});

const teamEdges = () => fks.filter((f) => isTeamTable(f.child) && isTeamTable(f.parent));
const before = (a: readonly number[], b: readonly number[]) =>
  (a[0] ?? 0) < (b[0] ?? 0) || (a[0] === b[0] && (a[1] ?? 0) < (b[1] ?? 0));

describe("FK order (ac-2)", () => {
  it("deletes every child before its parent unless the key cascades or sets null", () => {
    const listed = new Set(SAME_STATEMENT_EDGES.map((e) => `${e.child}->${e.parent}`));
    const wrong: string[] = [];
    for (const f of teamEdges()) {
      if (f.child === f.parent || f.action === "c" || f.action === "n" || f.action === "d") {
        continue;
      }
      const child = f.child as TeamTable;
      const parent = f.parent as TeamTable;
      if (before(deletionPosition(child), deletionPosition(parent))) continue;
      const together =
        f.action === "a" &&
        deletionRoot(child) === deletionRoot(parent) &&
        listed.has(`${child}->${parent}`);
      if (!together) wrong.push(`${f.name}: ${child} -> ${parent} (${f.action})`);
    }
    expect(wrong).toEqual([]);
  });

  it("treats SET NULL / SET DEFAULT as safe only when every column it sets is nullable", async () => {
    // A whole-key SET NULL that includes team_id NOT NULL would fail mid-deletion.
    const { rows } = await admin.query<{ name: string; col: string }>(
      `SELECT con.conname AS name, a.attname AS col
         FROM pg_constraint con
         JOIN pg_attribute a ON a.attrelid = con.conrelid
          AND a.attnum = ANY (CASE WHEN cardinality(con.confdelsetcols) > 0
                                   THEN con.confdelsetcols ELSE con.conkey END)
        WHERE con.contype = 'f' AND con.confdeltype IN ('n', 'd')
          AND con.connamespace = 'public'::regnamespace AND a.attnotnull
          AND con.conrelid::regclass::text = ANY ($1)`,
      [TEAM_TABLES],
    );
    expect(rows.map((r) => `${r.name}.${r.col}`)).toEqual([]);
  });

  it("lists no same-statement edge the schema does not have", () => {
    const real = new Set(
      teamEdges()
        .filter((f) => f.action === "a" && f.child !== f.parent)
        .map((f) => `${f.child}->${f.parent}`),
    );
    expect(
      SAME_STATEMENT_EDGES.map((e) => `${e.child}->${e.parent}`).filter((e) => !real.has(e)),
    ).toEqual([]);
  });

  it("acknowledges exactly the self-references that need care in batches", () => {
    const real = [
      ...new Set(
        teamEdges()
          .filter((f) => f.child === f.parent && (f.action === "a" || f.action === "r"))
          .map((f) => f.child),
      ),
    ].sort();
    const noted = Object.entries(DELETION_PLAN)
      .filter(([, p]) => p.selfReference !== undefined)
      .map(([t]) => t)
      .sort();
    expect(noted).toEqual(real);
  });

  it("removes every purged-by table through a NOT NULL cascade path to its purger", () => {
    const cascade = new Map<string, string[]>();
    for (const f of teamEdges()) {
      if (f.action === "c" && f.notNull && f.child !== f.parent) {
        cascade.set(f.child, [...(cascade.get(f.child) ?? []), f.parent]);
      }
    }
    const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
      if (from === to) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return (cascade.get(from) ?? []).some((p) => reaches(p, to, seen));
    };
    const missing = Object.entries(DELETION_PLAN)
      .filter(([, p]) => p.kind === "purged-by" && p.via === "cascade")
      .filter(([t, p]) => p.kind === "purged-by" && !reaches(t, p.by))
      .map(([t, p]) => `${t} purged-by ${p.kind === "purged-by" ? p.by : ""}`);
    expect(missing).toEqual([]);
  });
});

describe("site-wide references", () => {
  it("has a disposition for every site-wide table with a key or a team_id pointing at a Workspace", async () => {
    const { rows } = await admin.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'team_id'`,
    );
    const referencing = new Set([
      ...fks
        .filter((f) => !isTeamTable(f.child) && (f.parent === "teams" || isTeamTable(f.parent)))
        .map((f) => f.child),
      ...rows.map((r) => r.table_name).filter((t) => !isTeamTable(t)),
    ]);
    referencing.delete("teams");
    const planned = new Set(Object.keys(SITE_REFERENCE_PLAN));
    expect([...referencing].filter((t) => !planned.has(t)).sort()).toEqual([]);
  });

  it("has no site-wide key into a team table that would block the team rows' deletion", () => {
    const blocking = fks.filter(
      (f) => !isTeamTable(f.child) && isTeamTable(f.parent) && f.action !== "c",
    );
    expect(blocking.map((f) => f.name)).toEqual([]);
  });
});

describe("hold-copy triggers", () => {
  it("never write into a table the plan has already emptied", async () => {
    const { rows } = await admin.query<{ rel: string; src: string }>(
      `SELECT c.relname AS rel, p.prosrc AS src
         FROM pg_trigger t
         JOIN pg_class c ON c.oid = t.tgrelid
         JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace
          AND (t.tgtype & 8) <> 0`,
    );
    const wrong: string[] = [];
    for (const r of rows) {
      if (!isTeamTable(r.rel)) continue;
      for (const m of r.src.matchAll(/INSERT INTO\s+(?:"?public"?\.)?"?(\w+)"?/gi)) {
        const into = m[1] ?? "";
        if (!isTeamTable(into) || into === r.rel) continue;
        const same = deletionRoot(into) === deletionRoot(r.rel);
        if (!same && before(deletionPosition(into), deletionPosition(r.rel))) {
          wrong.push(`${r.rel} writes ${into}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

/** The statement a naive executor runs for one sequence entry (DW-6 batches the same order). */
function statementFor(table: TeamTable): string {
  const plan = DELETION_PLAN[table];
  const deletes = plan.kind === "custom" ? (plan.deletes ?? []) : [];
  const ctes = deletes.map((c, i) => `d${i} AS (DELETE FROM ${quoteIdent(c)} RETURNING 1)`);
  return `${ctes.length > 0 ? `WITH ${ctes.join(", ")} ` : ""}DELETE FROM ${quoteIdent(table)}`;
}

describe("running the plan on a seeded Workspace", () => {
  const going = randomUUID();
  const live = randomUUID();
  let app: KaijuDatabase;

  const counts = async (teamId: string): Promise<Record<string, number>> => {
    const out: Record<string, number> = {};
    for (const t of TEAM_TABLES) {
      const { rows } = await admin.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${quoteIdent(t)} WHERE team_id = $1`,
        [teamId],
      );
      out[t] = rows[0]?.n ?? 0;
    }
    return out;
  };

  beforeAll(async () => {
    const owner = createDb(inject("ownerUrl"));
    await owner.db.insert(teams).values([
      { id: going, slug: `dp-${going.slice(0, 8)}`, name: "Going" },
      { id: live, slug: `dp-${live.slice(0, 8)}`, name: "Live" },
    ]);
    await owner.close();
    app = createDb(inject("appUrl"));
    for (const t of TEAM_TABLES) {
      for (const teamId of [going, live]) {
        await withTeam(app.db, teamId, (tx) => PROBE_FIXTURES[t](tx, teamId));
      }
    }
    await admin.query(`SET session_replication_role = replica`);
    await admin.query(`UPDATE teams SET state = 'deleting' WHERE id = $1`, [going]);
    await admin.query(`SET session_replication_role = origin`);
  });

  afterAll(async () => {
    await app.close();
  });

  it("deletes every team table's rows in plan order, as the app role, and nothing of another team", async () => {
    const liveBefore = await counts(live);
    for (const entry of deletionSequence()) {
      await withTeam(app.db, going, (tx) => tx.execute(sql.raw(statementFor(entry.table)))).catch(
        (err: unknown) => {
          throw new Error(`${entry.step}/${entry.table}: ${String(err)}`, { cause: err });
        },
      );
    }
    const left = Object.entries(await counts(going)).filter(([, n]) => n > 0);
    expect(left).toEqual([]);
    expect(await counts(live)).toEqual(liveBefore);
  });
});
