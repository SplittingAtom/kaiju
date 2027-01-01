import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runMigrations } from "./migrate.js";
import {
  createTestDatabase,
  migrationsBefore,
  testServerUrl,
  type TestDatabase,
} from "./test-support/database.js";

/**
 * KOBE-1201 (Shared Folders, decision 1) as an upgrade runs it over a populated database: every
 * project and Repo that exists keeps **Review changes** and its named editors.
 */
const MARKER = `ADD COLUMN "save_mode"`;

let db: TestDatabase | undefined;
let older = "";
const teamId = randomUUID();
const userId = randomUUID();

async function asAdmin<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  if (!db) throw new Error("database not created");
  const c = new pg.Client({ connectionString: db.adminUrl });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  older = migrationsBefore(MARKER);
  db = await createTestDatabase(testServerUrl(), { migrationsFolder: older });
  await asAdmin(async (c) => {
    await c.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
      teamId,
      `t${teamId.slice(0, 8)}`,
    ]);
    await c.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
      userId,
      `${userId}@upgrade.test`,
    ]);
    for (const kind of ["project", "repo"]) {
      await c.query(
        `INSERT INTO projects (team_id, slug, name, kind, instructions, created_by)
         VALUES ($1, $2, 'P', $2, 'Be brief', $3)`,
        [teamId, kind, userId],
      );
    }
  });
  await runMigrations({ databaseUrl: db.ownerUrl, appRole: db.appRole });
}, 120_000);

afterAll(async () => {
  await db?.drop();
  if (older) rmSync(older, { recursive: true, force: true });
});

describe("upgrade to save modes (KOBE-1201)", () => {
  it("keeps existing projects and Repos on review, with chosen editors", async () => {
    const { rows } = await asAdmin((c) =>
      c.query(
        `SELECT kind, save_mode, edit_access, instructions FROM projects
          WHERE team_id = $1 ORDER BY kind`,
        [teamId],
      ),
    );
    const kept = { save_mode: "review", edit_access: "chosen", instructions: "Be brief" };
    expect(rows).toEqual([
      { kind: "project", ...kept },
      { kind: "repo", ...kept },
    ]);
  });
});
