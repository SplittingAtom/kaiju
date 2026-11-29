import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import { pgCodeOf } from "./pg-errors.js";
import { teams } from "./schema/index.js";
import type { TeamTable } from "./tenancy.js";
import { PROBE_FIXTURES } from "./testing/probe-fixtures/index.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-792 (DW-5, spec delete-workspace §5.7 "Guard change", D9, §6): the immutable and
 * append-only guards on team tables let a DELETE through only while the row's own Workspace is in
 * state `deleting` (`kobe_team_deleting(OLD.team_id)`), keep refusing UPDATE, and leave the KH001
 * legal-hold guards and the site-wide audit log alone. Only the `teams` guard (DW-1) can put a
 * Workspace in `deleting`; here the superuser sets the state directly (that guard has its own test).
 */
let app: KaijuDatabase;
let admin: pg.Client;

/** Each guarded table: an UPDATE its guard refuses, and the DELETE the deletion job would run. */
const GUARDED: Readonly<
  Record<string, { table: TeamTable; trigger: string; update: string; remove: string }>
> = {
  run_usage: {
    table: "run_usage",
    trigger: "run_usage_append_only",
    update: `UPDATE run_usage SET status = status`,
    remove: `DELETE FROM run_usage`,
  },
  model_spend_daily: {
    table: "model_spend_daily",
    trigger: "model_spend_daily_guard",
    update: `UPDATE model_spend_daily SET team_id = team_id`,
    remove: `DELETE FROM model_spend_daily`,
  },
  team_agent_versions: {
    table: "team_agent_versions",
    trigger: "team_agent_versions_immutable",
    update: `UPDATE team_agent_versions SET prompt = prompt || 'x'`,
    // The agent row points at its current version (NO ACTION both ways): one statement.
    remove: `WITH v AS (DELETE FROM team_agent_versions RETURNING 1) DELETE FROM team_agents`,
  },
  team_skill_versions: {
    table: "team_skill_versions",
    trigger: "team_skill_versions_immutable",
    update: `UPDATE team_skill_versions SET size_bytes = size_bytes + 1`,
    remove: `DELETE FROM team_skill_versions`,
  },
  semantic_memory_item_versions: {
    table: "semantic_memory_item_versions",
    trigger: "semantic_memory_item_versions_immutable",
    update: `UPDATE semantic_memory_item_versions SET statement = statement || 'x'`,
    // The item's current-version key is deferred: the items go in the same transaction.
    remove: `DELETE FROM semantic_memory_item_versions`,
  },
};
const GUARDED_TABLES = Object.keys(GUARDED);

async function newTeam(name: string): Promise<string> {
  const id = randomUUID();
  const owner = createDb(inject("ownerUrl"));
  try {
    await owner.db.insert(teams).values({ id, slug: `${name}-${id.slice(0, 8)}`, name });
  } finally {
    await owner.close();
  }
  return id;
}

/** Moves a team to `state` as the superuser (the `teams` guard is DW-1's, tested on its own). */
async function setState(teamId: string, state: string): Promise<void> {
  await admin.query(`SET session_replication_role = replica`);
  try {
    await admin.query(`UPDATE teams SET state = $2 WHERE id = $1`, [teamId, state]);
  } finally {
    await admin.query(`SET session_replication_role = origin`);
  }
}

/** An active Workspace-wide hold, written as the superuser (the holds guard has its own tests). */
async function placeWorkspaceHold(teamId: string): Promise<string> {
  const [placer, approver] = [randomUUID(), randomUUID()];
  for (const u of [placer, approver]) {
    await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Holder', $2)`, [
      u,
      `${u}@tdg.test`,
    ]);
  }
  await admin.query(`SET session_replication_role = replica`);
  try {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO legal_holds
         (team_id, user_id, reason, placed_by, status, approved_by, approved_at)
       VALUES ($1, NULL, 'matter', $2, 'active', $3, now()) RETURNING id`,
      [teamId, placer, approver],
    );
    return rows[0]?.id ?? "";
  } finally {
    await admin.query(`SET session_replication_role = origin`);
  }
}

async function seed(teamId: string, table: TeamTable): Promise<void> {
  await withTeam(app.db, teamId, (tx) => PROBE_FIXTURES[table](tx, teamId));
}

async function rowsOf(table: string, teamId: string): Promise<number> {
  const { rows } = await admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ${table} WHERE team_id = $1`,
    [teamId],
  );
  return rows[0]?.n ?? 0;
}

/** Runs `statements` in one withTeam transaction; returns the SQLSTATE or "ok". */
async function attempt(teamId: string, ...statements: string[]): Promise<string> {
  try {
    await withTeam(app.db, teamId, async (tx) => {
      for (const s of statements) await tx.execute(sql.raw(s));
    });
    return "ok";
  } catch (err) {
    return pgCodeOf(err) ?? String(err);
  }
}

/** The companion delete a table needs in the same transaction (deferred keys). */
function companion(table: string): string[] {
  return table === "semantic_memory_item_versions" ? [`DELETE FROM semantic_memory_items`] : [];
}

beforeAll(async () => {
  app = createDb(inject("appUrl"));
  admin = new pg.Client({ connectionString: inject("adminUrl") });
  await admin.connect();
});

afterAll(async () => {
  await app.close();
  await admin.end();
});

describe("kobe_team_deleting(team)", () => {
  it("is invoker rights with a pinned search_path", async () => {
    const { rows } = await admin.query<{
      prosecdef: boolean;
      provolatile: string;
      proconfig: string[] | null;
    }>(
      `SELECT prosecdef, provolatile, proconfig FROM pg_proc
        WHERE oid = 'public.kobe_team_deleting(uuid)'::regprocedure`,
    );
    expect(rows[0]?.prosecdef).toBe(false);
    expect(rows[0]?.provolatile).toBe("s");
    expect(rows[0]?.proconfig?.some((c) => c.startsWith("search_path="))).toBe(true);
  });

  it("is true only for a Workspace in state deleting", async () => {
    const id = await newTeam("tdg-state");
    const ask = async (team: string) =>
      (await app.pool.query<{ d: boolean }>(`SELECT kobe_team_deleting($1) AS d`, [team])).rows[0]
        ?.d;
    const seen: Record<string, boolean | undefined> = {};
    for (const state of ["active", "pending_deletion", "deleting", "deleted"]) {
      await setState(id, state);
      seen[state] = await ask(id);
    }
    expect(seen).toEqual({
      active: false,
      pending_deletion: false,
      deleting: true,
      deleted: false,
    });
    expect(await ask(randomUUID())).toBe(false);
  });
});

describe.each(GUARDED_TABLES)("%s", (name) => {
  const g = GUARDED[name] as (typeof GUARDED)[string];
  let live = "";
  let going = "";

  beforeAll(async () => {
    live = await newTeam("tdg-live");
    going = await newTeam("tdg-going");
    await seed(live, g.table);
    await seed(going, g.table);
  });

  it("refuses DELETE in a live Workspace", async () => {
    expect(await attempt(live, g.remove, ...companion(name))).not.toBe("ok");
    expect(await rowsOf(g.table, live)).toBeGreaterThan(0);
  });

  it("refuses DELETE while the Workspace is pending deletion", async () => {
    await setState(going, "pending_deletion");
    expect(await attempt(going, g.remove, ...companion(name))).not.toBe("ok");
    expect(await rowsOf(g.table, going)).toBeGreaterThan(0);
  });

  it("still refuses UPDATE while the Workspace is deleting", async () => {
    await setState(going, "deleting");
    expect(await attempt(going, g.update)).not.toBe("ok");
  });

  it("lets nothing through for another Workspace's rows (probe)", async () => {
    await setState(going, "deleting");
    // From the live team: its own rows stay guarded; the deleting team's rows are invisible.
    expect(await attempt(live, g.remove, ...companion(name))).not.toBe("ok");
    const crossed = await withTeam(app.db, live, (tx) =>
      tx.execute(sql.raw(`DELETE FROM ${g.table} WHERE team_id = '${going}'`)),
    );
    expect(crossed.rowCount).toBe(0);
    // From the deleting team: the live team's rows are invisible too.
    const back = await withTeam(app.db, going, (tx) =>
      tx.execute(sql.raw(`DELETE FROM ${g.table} WHERE team_id = '${live}'`)),
    );
    expect(back.rowCount).toBe(0);
    expect(await rowsOf(g.table, live)).toBeGreaterThan(0);
    expect(await rowsOf(g.table, going)).toBeGreaterThan(0);
  });

  it("allows DELETE of the deleting Workspace's own rows", async () => {
    await setState(going, "deleting");
    expect(await attempt(going, g.remove, ...companion(name))).toBe("ok");
    expect(await rowsOf(g.table, going)).toBe(0);
    expect(await rowsOf(g.table, live)).toBeGreaterThan(0);
  });
});

describe("what the guard change leaves alone (ac-3)", () => {
  it("gates exactly the guarded tables' DELETE triggers, and nothing else names the function", async () => {
    const { rows } = await admin.query<{ rel: string; name: string; def: string }>(
      `SELECT tgrelid::regclass::text AS rel, tgname AS name, pg_get_triggerdef(oid) AS def
         FROM pg_trigger
        WHERE NOT tgisinternal AND pg_get_triggerdef(oid) LIKE '%kobe_team_deleting%'
        ORDER BY 1, 2`,
    );
    expect(rows.map((r) => [r.rel, r.name])).toEqual(
      GUARDED_TABLES.map((t) => [t, `${GUARDED[t]?.trigger}_delete`]).sort(),
    );
    for (const r of rows) {
      expect(r.def).toMatch(/BEFORE DELETE ON/);
      expect(r.def).toMatch(/WHEN \(\(NOT kobe_team_deleting\(old\.team_id\)\)\) EXECUTE/);
    }
    // No function body (KH001 guards, the audit-log guard, ...) consults the deleting state,
    // except the break-glass guard (KOBE-796, migration 0269): there it lets the deletion job
    // revoke a Workspace's open grants as the system, which only ever narrows access.
    const fns = await admin.query<{ name: string }>(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosrc LIKE '%kobe_team_deleting%'`,
    );
    expect(fns.rows).toEqual([{ name: "break_glass_grants_guard" }]);
    // Nor a look-alike: the predicate written inline (`state = 'deleting'`) or the function's name
    // built up for dynamic SQL (any split that keeps "deleting" whole). Only the teams guard and
    // the function itself may mention the word. Limit: "deleting" itself split up, or the state
    // compared through a variable, is beyond a text scan; review still has to catch those.
    const lookalikes = await admin.query<{ name: string }>(
      `SELECT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.prosrc ~* 'deleting'
        ORDER BY 1`,
    );
    expect(lookalikes.rows.map((r) => r.name)).toEqual([
      "break_glass_grants_guard",
      "kobe_team_deleting",
      "teams_deletion_guard",
    ]);
    const quals = await admin.query<{ what: string }>(
      `SELECT 'trigger ' || tgname AS what FROM pg_trigger
        WHERE NOT tgisinternal AND pg_get_triggerdef(oid) ~* '''deleting'''
       UNION ALL
       SELECT 'policy ' || tablename || '.' || policyname FROM pg_policies
        WHERE coalesce(qual, '') || coalesce(with_check, '') ~* '''deleting'''`,
    );
    expect(quals.rows).toEqual([]);
    // Nor any RLS policy, view, column default or check constraint: the exception can't spread.
    const other = await admin.query<{ what: string }>(
      `SELECT 'policy ' || tablename || '.' || policyname AS what FROM pg_policies
        WHERE coalesce(qual, '') || coalesce(with_check, '') LIKE '%kobe_team_deleting%'
       UNION ALL
       SELECT 'view ' || viewname FROM pg_views
        WHERE schemaname = 'public' AND definition LIKE '%kobe_team_deleting%'
       UNION ALL
       SELECT 'default ' || adrelid::regclass::text FROM pg_attrdef
        WHERE pg_get_expr(adbin, adrelid) LIKE '%kobe_team_deleting%'
       UNION ALL
       SELECT 'constraint ' || conname FROM pg_constraint
        WHERE contype = 'c' AND pg_get_constraintdef(oid) LIKE '%kobe_team_deleting%'`,
    );
    expect(other.rows).toEqual([]);
  });

  it("keeps each guard's UPDATE (and INSERT) trigger ungated", async () => {
    for (const t of GUARDED_TABLES) {
      const trigger = GUARDED[t]?.trigger ?? "";
      const { rows } = await admin.query<{ def: string }>(
        `SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger
          WHERE tgrelid = $1::regclass AND tgname = $2`,
        [t, trigger],
      );
      expect(rows[0]?.def, t).toMatch(/UPDATE ON/);
      expect(rows[0]?.def, t).not.toMatch(/DELETE/);
      expect(rows[0]?.def, t).not.toMatch(/WHEN/);
    }
  });

  it("still refuses DELETE under a legal hold (KH001) while the Workspace is deleting", async () => {
    // A relaxed guard's table: its BEFORE guard is skipped, the KH001 hold guard still refuses.
    const id = await newTeam("tdg-held");
    await seed(id, "semantic_memory_item_versions");
    const holdId = await placeWorkspaceHold(id);
    try {
      await setState(id, "deleting");
      expect(
        await attempt(
          id,
          `DELETE FROM semantic_memory_item_versions`,
          `DELETE FROM semantic_memory_items`,
        ),
      ).toBe("KH001");
      expect(await rowsOf("semantic_memory_item_versions", id)).toBeGreaterThan(0);
    } finally {
      await admin.query(`SET session_replication_role = replica`);
      await admin.query(`DELETE FROM legal_holds WHERE id = $1`, [holdId]);
      await admin.query(`SET session_replication_role = origin`);
    }
  });

  it("still refuses DELETE on the audit log for the app role", async () => {
    const id = await newTeam("tdg-audit");
    await setState(id, "deleting");
    const err = await app.pool.query(`DELETE FROM audit_log WHERE team_id = $1`, [id]).then(
      () => "ok",
      (e: unknown) => pgCodeOf(e) ?? String(e),
    );
    expect(err).not.toBe("ok");
  });
});
