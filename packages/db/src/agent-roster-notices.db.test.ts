import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, testServerUrl, type TestDatabase } from "./test-support/database.js";

/**
 * KOBE-1146 (migration 0336): an `agent.roster.*` notification names its agent, its roster and
 * who acted, and only `pinned_behind` names a version; other kinds carry none of these columns.
 * Checked as the owner (the checks are what refuse, not RLS).
 */
let db: TestDatabase | undefined;
let admin: pg.Client;
const team = randomUUID();
const ann = randomUUID();
const bob = randomUUID();
const agent = randomUUID();

beforeAll(async () => {
  db = await createTestDatabase(testServerUrl());
  admin = new pg.Client({ connectionString: db.adminUrl });
  await admin.connect();
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Ann', 'ann@n.test')`, [ann]);
  await admin.query(`INSERT INTO users (id, name, email) VALUES ($1, 'Bob', 'bob@n.test')`, [bob]);
  await admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'fin', 'Finance')`, [team]);
  await admin.query(
    `INSERT INTO site_agents (id, scope, owner_user_id, slug, frontmatter)
     VALUES ($1, 'personal', $2, 'ledger', '{"name":"Ledger"}')`,
    [agent, ann],
  );
});

afterAll(async () => {
  await admin?.end();
  await db?.drop();
});

type Row = {
  kind: string;
  actor?: string | null;
  agent?: string | null;
  roster?: string | null;
  version?: number | null;
};

const insert = (r: Row) =>
  admin.query(
    `INSERT INTO notifications (team_id, user_id, kind, actor_user_id, agent_id, agent_roster, agent_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      team,
      ann,
      r.kind,
      r.actor === undefined ? bob : r.actor,
      r.agent === undefined ? agent : r.agent,
      r.roster === undefined ? "team" : r.roster,
      r.version ?? null,
    ],
  );

describe("agents roster notifications (KOBE-1146)", () => {
  it("accepts a notice that names its agent, roster and actor", async () => {
    await insert({ kind: "agent.roster.removed" });
    await insert({ kind: "agent.roster.proposal_received", roster: "site" });
    await insert({ kind: "agent.roster.pinned_behind", version: 1 });
  });

  it.each<[string, Row, string]>([
    ["no actor", { kind: "agent.roster.removed", actor: null }, "notifications_actor"],
    ["no agent", { kind: "agent.roster.removed", agent: null }, "notifications_agent"],
    ["no roster", { kind: "agent.roster.removed", roster: null }, "notifications_agent"],
    ["an unknown roster", { kind: "agent.roster.removed", roster: "x" }, "notifications_agent"],
    [
      "a version off pinned_behind",
      { kind: "agent.roster.removed", version: 2 },
      "notifications_agent",
    ],
    [
      "pinned_behind without a version",
      { kind: "agent.roster.pinned_behind" },
      "notifications_agent",
    ],
    ["version 0", { kind: "agent.roster.pinned_behind", version: 0 }, "notifications_agent"],
  ])("refuses %s", async (_what, row, constraint) => {
    await expect(insert(row)).rejects.toMatchObject({ code: "23514", constraint });
  });

  it("refuses agent columns on another kind", async () => {
    await expect(
      insert({ kind: "team.member.added", agent, roster: "team" }),
    ).rejects.toMatchObject({ code: "23514", constraint: "notifications_agent" });
  });

  it("goes with its agent", async () => {
    const other = randomUUID();
    await admin.query(
      `INSERT INTO site_agents (id, scope, owner_user_id, slug, frontmatter)
       VALUES ($1, 'personal', $2, 'gone', '{"name":"Gone"}')`,
      [other, ann],
    );
    await insert({ kind: "agent.roster.removed", agent: other });
    await admin.query(`DELETE FROM site_agents WHERE id = $1`, [other]);
    const { rows } = await admin.query(`SELECT 1 FROM notifications WHERE agent_id = $1`, [other]);
    expect(rows).toHaveLength(0);
  });
});
