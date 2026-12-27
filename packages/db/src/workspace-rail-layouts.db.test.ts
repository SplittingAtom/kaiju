import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { pgErrorOf } from "./pg-errors.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-1129 (Workspace Rail, WR-3): the constraints and cascades of workspace_rail_layouts (team
 * isolation: probe.db.test; the policy text: catalog.db.test; Workspace deletion:
 * deletion-plan.db.test; one member never reaching another's row: the server's route test).
 */
const app = createDb(inject("appUrl"), { max: 4 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });

async function team(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    id,
    `wr-${id.slice(0, 8)}`,
  ]);
  return id;
}

async function member(teamId: string): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    id,
    `${id}@workspace-rail.test`,
  ]);
  await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`, [
    teamId,
    id,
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

const LAYOUT = JSON.stringify({ open: ["projects", "my-files"], sizes: { projects: 1 } });

const put = (teamId: string, userId: string, layout = LAYOUT) =>
  withTeam(app.db, teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO workspace_rail_layouts (team_id, user_id, layout)
      VALUES (${teamId}, ${userId}, ${layout}::jsonb)`),
  );

const rows = async (teamId: string) =>
  Number(
    (
      await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM workspace_rail_layouts WHERE team_id = $1`,
        [teamId],
      )
    ).rows[0]?.n ?? 0,
  );

beforeAll(async () => {
  await admin.connect();
});

afterAll(async () => {
  await admin.end();
  await app.close();
});

describe("workspace_rail_layouts", () => {
  it("keeps one layout per member and Workspace, a JSON object of at most 4096 bytes", async () => {
    const t = await team();
    const u = await member(t);
    await put(t, u);
    expect(await violation(put(t, u))).toBe("workspace_rail_layouts_team_id_user_id_pk");
    const v = await member(t);
    expect(await violation(put(t, v, "[]"))).toBe("workspace_rail_layouts_layout");
    const big = JSON.stringify({ open: ["x".repeat(5000)], sizes: {} });
    expect(await violation(put(t, v, big))).toBe("workspace_rail_layouts_layout");
    expect(await rows(t)).toBe(1);
  });

  it("refuses a row for someone who is not a member of the Workspace", async () => {
    const t = await team();
    const outsider = await member(await team());
    expect(await violation(put(t, outsider))).toBe("workspace_rail_layouts_member_fk");
  });

  it("goes with the membership (offboarding)", async () => {
    const t = await team();
    const u = await member(t);
    const v = await member(t);
    await put(t, u);
    await put(t, v);
    await admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [t, u]);
    expect(await rows(t)).toBe(1);
    await admin.query(`DELETE FROM team_members WHERE team_id = $1`, [t]);
    expect(await rows(t)).toBe(0);
  });

  it("is invisible from another Workspace (team policy)", async () => {
    const t = await team();
    const other = await team();
    const u = await member(t);
    await put(t, u);
    const seen = await withTeam(app.db, other, (tx) =>
      tx.execute(sql`SELECT 1 FROM workspace_rail_layouts WHERE team_id = ${t}`),
    );
    expect(seen.rows).toHaveLength(0);
  });
});
