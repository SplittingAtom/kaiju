import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { pgErrorOf } from "./pg-errors.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-1207 (Shared Folders UI8): constraints and cascades of folder_visits, and who saved a version
 * (project_commits.agent_name, by_schedule). Team isolation: probe.db.test; the policy text:
 * catalog.db.test; Workspace deletion: deletion-plan.db.test.
 */
const app = createDb(inject("appUrl"), { max: 4 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });

async function team(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    id,
    `fv-${id.slice(0, 8)}`,
  ]);
  return id;
}

async function member(teamId: string): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    id,
    `${id}@fv.test`,
  ]);
  await admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`, [
    teamId,
    id,
  ]);
  return id;
}

async function folder(teamId: string, createdBy: string): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `INSERT INTO projects (team_id, id, slug, name, kind, save_mode, created_by)
     VALUES ($1, $2, $3, 'F', 'folder', 'direct', $4)`,
    [teamId, id, `f-${id.slice(0, 8)}`, createdBy],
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

const visit = (teamId: string, userId: string, folderId: string, seen = 0, opened = 1) =>
  withTeam(app.db, teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO folder_visits (team_id, user_id, folder_id, seen_seq, opened_seq)
      VALUES (${teamId}, ${userId}, ${folderId}, ${seen}, ${opened})`),
  );

const rows = async (teamId: string) =>
  Number(
    (
      await admin.query<{ n: string }>(
        `SELECT count(*) AS n FROM folder_visits WHERE team_id = $1`,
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

describe("folder_visits", () => {
  it("keeps one row per member and folder, of one Workspace, and never goes back", async () => {
    const [t, other] = [await team(), await team()];
    const [u, v] = [await member(t), await member(other)];
    const f = await folder(t, u);
    await visit(t, u, f);
    expect(await violation(visit(t, u, f))).toMatch(/_pk$/);
    expect(await violation(visit(t, v, f))).toBe("folder_visits_member_fk");
    expect(await violation(visit(t, u, await folder(other, v)))).toBe("folder_visits_folder_fk");
    const g = await folder(t, u);
    expect(await violation(visit(t, u, g, 2, 1))).toBe("folder_visits_seqs");
    expect(await violation(visit(t, u, g, -1, 1))).toBe("folder_visits_seqs");
  });

  it("goes with the membership and with the folder", async () => {
    const t = await team();
    const [u, v] = [await member(t), await member(t)];
    const [f, g] = [await folder(t, u), await folder(t, u)];
    for (const user of [u, v]) for (const id of [f, g]) await visit(t, user, id);
    await admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [t, v]);
    expect(await rows(t)).toBe(2);
    await admin.query(`DELETE FROM projects WHERE id = $1`, [f]);
    expect(await rows(t)).toBe(1);
  });
});

describe("who saved a version", () => {
  it("names an agent or a schedule only on an agent's version", async () => {
    const t = await team();
    const u = await member(t);
    const f = await folder(t, u);
    let seq = 0;
    const commit = (kind: string, agent: string | null, bySchedule: boolean) =>
      withTeam(app.db, t, (tx) =>
        tx.execute(sql`
          INSERT INTO project_commits (team_id, project_id, seq, author_user_id, author_kind,
                                       agent_name, by_schedule, message, file_count, bytes)
          VALUES (${t}, ${f}, ${++seq}, ${u}, ${kind}, ${agent}, ${bySchedule}, 'm', 0, 0)`),
      );
    await commit("user", null, false);
    await commit("agent", null, false);
    await commit("agent", "Reporter", true);
    expect(await violation(commit("user", "Reporter", false))).toBe("project_commits_agent");
    expect(await violation(commit("user", null, true))).toBe("project_commits_agent");
    expect(await violation(commit("agent", "", false))).toBe("project_commits_agent_name");
  });
});
