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
 * KOBE-934's migrations as an upgrade runs them (the owner role): every connector a team already
 * enabled lets members use their Site credential (the switch defaults on), and the new user table
 * is locked to the member set by withUser: nothing is visible or writable without it.
 */
const MARKER = 'CREATE TABLE "member_connector_credentials"';

let db: TestDatabase | undefined;
let older = "";
const team = randomUUID();
const user = randomUUID();
const connector = randomUUID();

async function withClient<T>(url: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

const database = (): TestDatabase => {
  if (!db) throw new Error("database not created");
  return db;
};

beforeAll(async () => {
  older = migrationsBefore(MARKER);
  db = await createTestDatabase(testServerUrl(), { migrationsFolder: older });
  await withClient(db.adminUrl, async (c) => {
    await c.query(`INSERT INTO users (id, name, email) VALUES ($1, 'U', $2)`, [
      user,
      `${user}@up.test`,
    ]);
    await c.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [
      team,
      `up-${team.slice(0, 8)}`,
    ]);
    await c.query(
      `INSERT INTO connectors (id, name, url, auth_kind) VALUES ($1, 'up-key', 'https://x.example/mcp', 'api_key')`,
      [connector],
    );
    await c.query(
      `INSERT INTO team_connectors (team_id, connector_id, enabled_by) VALUES ($1, $2, $3)`,
      [team, connector, user],
    );
  });
}, 120_000);

afterAll(async () => {
  await db?.drop();
  if (older) rmSync(older, { recursive: true, force: true });
});

describe("Site member credentials on upgrade (KOBE-934)", () => {
  it("turns the switch on for enabled connectors and locks the new table to its member", async () => {
    const { ownerUrl, appRole, adminUrl, appUrl } = database();
    await runMigrations({ databaseUrl: ownerUrl, appRole });
    await withClient(adminUrl, async (c) => {
      const res = await c.query(`SELECT member_site_credentials AS on FROM team_connectors`);
      expect(res.rows).toEqual([{ on: true }]);
    });
    await withClient(appUrl, async (c) => {
      const insert = `INSERT INTO member_connector_credentials (user_id, connector_id, sealed, key_id, hint, url_sha256)
                      VALUES ($1, $2, 'e1.k.x', 'k', '••••', repeat('a', 64))`;
      await expect(c.query(insert, [user, connector])).rejects.toThrow(/row-level security/);
      await c.query("BEGIN");
      await c.query(`SELECT set_config('kaiju.user_id', $1, true)`, [user]);
      await c.query(insert, [user, connector]);
      await c.query("COMMIT");
      const outside = await c.query(`SELECT count(*)::int AS n FROM member_connector_credentials`);
      expect(outside.rows).toEqual([{ n: 0 }]);
    });
  });
});
