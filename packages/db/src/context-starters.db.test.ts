import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { pgErrorOf } from "./pg-errors.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-1001 (context-aware starters, spec smart-starters 7.3): the constraints and cascades of
 * context_starter_cache and context_starter_member_prefs (team isolation: probe.db.test; the
 * policy text: catalog.db.test; Workspace deletion: deletion-plan.db.test).
 */
const app = createDb(inject("appUrl"), { max: 4 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });

async function member(teamId: string): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    id,
    `${id}@context-starters.test`,
  ]);
  await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`, [
    teamId,
    id,
  ]);
  return id;
}

async function team(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    id,
    `cs-${id.slice(0, 8)}`,
  ]);
  return id;
}

async function violation(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (err) {
    return pgErrorOf(err)?.constraint ?? pgErrorOf(err)?.code;
  }
  return undefined;
}

const KEY = "b".repeat(64);
const CHIPS = JSON.stringify([{ label: "Chart it", prompt: "Chart revenue by month." }]);

const cache = (teamId: string, userId: string, key = KEY, chips = CHIPS) =>
  withTeam(app.db, teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO context_starter_cache (team_id, user_id, cache_key, chips, expires_at)
      VALUES (${teamId}, ${userId}, ${key}, ${chips}::jsonb, now() + interval '24 hours')`),
  );

const rows = async (table: string, teamId: string) =>
  Number(
    (
      await admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE team_id = $1`, [
        teamId,
      ])
    ).rows[0]?.n ?? 0,
  );

beforeAll(async () => {
  await admin.connect();
});

afterAll(async () => {
  await admin.end();
  await app.close();
});

describe("context_starter_cache", () => {
  it("keeps one answer per member and key, chips 1..4, a sha-256 key", async () => {
    const t = await team();
    const u = await member(t);
    await cache(t, u);
    expect(await violation(cache(t, u))).toBe("context_starter_cache_team_id_user_id_cache_key_pk");
    expect(await violation(cache(t, u, "not-a-hash"))).toBe("context_starter_cache_key");
    expect(await violation(cache(t, u, "c".repeat(64), "[]"))).toBe("context_starter_cache_chips");
    const five = JSON.stringify(Array.from({ length: 5 }, () => ({ label: "a", prompt: "b" })));
    expect(await violation(cache(t, u, "d".repeat(64), five))).toBe("context_starter_cache_chips");
    expect(await rows("context_starter_cache", t)).toBe(1);
  });

  it("refuses a row for someone who is not a member", async () => {
    const t = await team();
    const other = await team();
    const outsider = await member(other);
    expect(await violation(cache(t, outsider))).toBe("context_starter_cache_member_fk");
  });

  it("goes with the membership (offboarding) and the Workspace", async () => {
    const t = await team();
    const u = await member(t);
    const v = await member(t);
    await cache(t, u);
    await cache(t, v);
    await admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [t, u]);
    expect(await rows("context_starter_cache", t)).toBe(1);
    await admin.query(`DELETE FROM team_members WHERE team_id = $1`, [t]);
    expect(await rows("context_starter_cache", t)).toBe(0);
  });
});

describe("context_starter_member_prefs", () => {
  it("holds one hide per member and goes with the membership", async () => {
    const t = await team();
    const u = await member(t);
    const put = () =>
      withTeam(app.db, t, (tx) =>
        tx.execute(sql`
          INSERT INTO context_starter_member_prefs (team_id, user_id, hidden)
          VALUES (${t}, ${u}, true)`),
      );
    await put();
    expect(await violation(put())).toBe("context_starter_member_prefs_team_id_user_id_pk");
    await admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [t, u]);
    expect(await rows("context_starter_member_prefs", t)).toBe(0);
  });
});

describe("run_usage kind context_starters", () => {
  it("is in both CHECKs as a run-less, sandbox-less server call", async () => {
    const res = await admin.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname IN ('run_usage_kind', 'run_usage_kind_shape') ORDER BY conname`,
    );
    expect(res.rows).toHaveLength(2);
    for (const r of res.rows) expect(r.def).toContain("context_starters");
  });
});
