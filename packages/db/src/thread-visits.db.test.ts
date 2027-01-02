import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { pgErrorOf } from "./pg-errors.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-1226: constraints, cascades and row security of thread_visits. Team isolation:
 * probe.db.test; the policy text: catalog.db.test; Workspace deletion: deletion-plan.db.test.
 */
const app = createDb(inject("appUrl"), { max: 4 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });

async function team(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    id,
    `tv-${id.slice(0, 8)}`,
  ]);
  return id;
}

async function member(teamId: string): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    id,
    `${id}@tv.test`,
  ]);
  await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`, [
    teamId,
    id,
  ]);
  return id;
}

async function thread(teamId: string, owner: string): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `INSERT INTO threads (team_id, id, owner_user_id, title) VALUES ($1, $2, $3, 'C')`,
    [teamId, id, owner],
  );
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

const visit = (teamId: string, userId: string, threadId: string) =>
  withTeam(app.db, teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO thread_visits (team_id, user_id, thread_id)
      VALUES (${teamId}, ${userId}, ${threadId})`),
  );

const rows = async (teamId: string) =>
  Number(
    (
      await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM thread_visits WHERE team_id = $1`,
        [teamId],
      )
    ).rows[0]?.n,
  );

beforeAll(async () => {
  await admin.connect();
});

afterAll(async () => {
  await admin.end();
  await app.close();
});

describe("thread_visits", () => {
  it("keeps one row per member and thread, of one Workspace", async () => {
    const [t, other] = [await team(), await team()];
    const [u, v] = [await member(t), await member(other)];
    const c = await thread(t, u);
    await visit(t, u, c);
    expect(await violation(visit(t, u, c))).toMatch(/_pk$/);
    expect(await violation(visit(t, v, c))).toBe("thread_visits_member_fk");
    expect(await violation(visit(t, u, await thread(other, v)))).toBe("thread_visits_thread_fk");
  });

  it("goes with the membership and with the thread", async () => {
    const t = await team();
    const [u, v] = [await member(t), await member(t)];
    const [c, d] = [await thread(t, u), await thread(t, u)];
    for (const user of [u, v]) for (const id of [c, d]) await visit(t, user, id);
    await admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [t, v]);
    expect(await rows(t)).toBe(2);
    await admin.query(`DELETE FROM threads WHERE team_id = $1 AND id = $2`, [t, c]);
    expect(await rows(t)).toBe(1);
  });

  it("has forced row security and the team policy only: no break-glass read", async () => {
    const { rows: security } = await admin.query(
      `SELECT relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class
        WHERE oid = 'thread_visits'::regclass`,
    );
    expect(security).toEqual([{ on: true, forced: true }]);
    const { rows: policies } = await admin.query(
      `SELECT policyname FROM pg_policies WHERE tablename = 'thread_visits'`,
    );
    expect(policies).toEqual([{ policyname: "team_isolation" }]);
  });
});
