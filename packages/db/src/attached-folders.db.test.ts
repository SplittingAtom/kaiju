import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { pgErrorOf } from "./pg-errors.js";
import { withTeam } from "./with-team.js";

/**
 * KOBE-1208 (Shared Folders section 6): constraints and cascades of project_attached_folders,
 * thread_attached_folders and projects.attach_to_new, as the app role (team isolation:
 * probe.db.test; the policy text: catalog.db.test; Workspace deletion: deletion-plan.db.test).
 */
const app = createDb(inject("appUrl"), { max: 4 });
const admin = new pg.Client({ connectionString: inject("adminUrl") });
let user = "";

async function team(): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
    id,
    `af-${id.slice(0, 8)}`,
  ]);
  return id;
}

async function project(teamId: string, kind = "project"): Promise<string> {
  const id = randomUUID();
  await admin.query(
    `INSERT INTO projects (team_id, id, slug, name, kind, save_mode, created_by)
     VALUES ($1, $2, $3, 'P', $4, $5, $6)`,
    [teamId, id, `p-${id.slice(0, 8)}`, kind, kind === "folder" ? "direct" : "review", user],
  );
  return id;
}

async function thread(teamId: string): Promise<string> {
  const id = randomUUID();
  await admin.query(`INSERT INTO threads (team_id, id, owner_user_id) VALUES ($1, $2, $3)`, [
    teamId,
    id,
    user,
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

const toProject = (teamId: string, projectId: string, folderId: string) =>
  withTeam(app.db, teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO project_attached_folders (team_id, project_id, folder_id, attached_by)
      VALUES (${teamId}, ${projectId}, ${folderId}, ${user})`),
  );

const toThread = (teamId: string, threadId: string, folderId: string, source = "owner") =>
  withTeam(app.db, teamId, (tx) =>
    tx.execute(sql`
      INSERT INTO thread_attached_folders (team_id, thread_id, folder_id, source)
      VALUES (${teamId}, ${threadId}, ${folderId}, ${source})`),
  );

const rows = async (table: string, teamId: string) =>
  Number(
    (
      await admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE team_id = $1`, [
        teamId,
      ])
    ).rows[0]?.n,
  );

beforeAll(async () => {
  await admin.connect();
  user = randomUUID();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
    user,
    `${user}@af.test`,
  ]);
});

afterAll(async () => {
  await admin.end();
  await app.close();
});

describe("attached folders", () => {
  it("attaches a folder once, and only within its Workspace", async () => {
    const t = await team();
    const other = await team();
    const [p, th, f] = [await project(t), await thread(t), await project(t, "folder")];
    const foreign = await project(other, "folder");
    await toProject(t, p, f);
    await toThread(t, th, f, "marked");
    expect(await violation(toProject(t, p, f))).toMatch(/_pk$/);
    expect(await violation(toThread(t, th, f))).toMatch(/_pk$/);
    expect(await violation(toProject(t, p, foreign))).toBe("project_attached_folders_folder_fk");
    expect(await violation(toThread(t, th, foreign))).toBe("thread_attached_folders_folder_fk");
    expect(await violation(toProject(t, f, f))).toBe("project_attached_folders_other");
    expect(await violation(toThread(t, th, p, "agent"))).toBe("thread_attached_folders_source");
  });

  it("goes with the folder, the project or the conversation", async () => {
    const t = await team();
    const [p, th] = [await project(t), await thread(t)];
    const [a, b] = [await project(t, "folder"), await project(t, "folder")];
    for (const f of [a, b]) {
      await toProject(t, p, f);
      await toThread(t, th, f);
    }
    await admin.query(`DELETE FROM projects WHERE id = $1`, [a]);
    expect(await rows("project_attached_folders", t)).toBe(1);
    expect(await rows("thread_attached_folders", t)).toBe(1);
    await admin.query(`DELETE FROM projects WHERE id = $1`, [p]);
    await admin.query(`DELETE FROM threads WHERE id = $1`, [th]);
    expect(await rows("project_attached_folders", t)).toBe(0);
    expect(await rows("thread_attached_folders", t)).toBe(0);
  });
});

describe("projects.attach_to_new", () => {
  const mark = (id: string) =>
    admin.query(`UPDATE projects SET attach_to_new = true WHERE id = $1`, [id]);

  it("marks only an active folder", async () => {
    const t = await team();
    const folder = await project(t, "folder");
    expect(await violation(mark(await project(t)))).toBe("projects_attach_to_new");
    await mark(folder);
    const archive = (also: string) =>
      admin.query(`UPDATE projects SET archived_at = now() ${also} WHERE id = $1`, [folder]);
    expect(await violation(archive(""))).toBe("projects_attach_to_new");
    await archive(", attach_to_new = false");
    expect(await violation(mark(folder))).toBe("projects_attach_to_new");
  });
});
