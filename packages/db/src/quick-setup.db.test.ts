import { randomUUID } from "node:crypto";
import pg from "pg";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDb } from "./client.js";
import {
  QuickSetupTeamError,
  SetupModeOffError,
  SKILLS_SETUP_MODE_KEY,
  quickSetupTeams,
  readSkillsSetupMode,
  withQuickSetupTeam,
} from "./quick-setup.js";
import { siteSettings, teams } from "./schema/index.js";
import { TEAM_ID_SETTING } from "./settings.js";
import { withTeam } from "./with-team.js";

/**
 * Skills QuickSetup's Workspace visit (KOBE-993; CLAUDE.md, user-approved 2026-12-12): only while
 * Setup mode is on, only active non-Registry Workspaces from `teams`, the team set
 * transaction-locally for that one transaction, refused inside another team's transaction.
 */
const app = createDb(inject("appUrl"), { max: 2 });
afterAll(() => app.close());

const active = randomUUID();
const other = randomUUID();
const pending = randomUUID();

async function setMode(value: string | null): Promise<void> {
  await app.db.delete(siteSettings).where(sql`${siteSettings.key} = ${SKILLS_SETUP_MODE_KEY}`);
  if (value !== null)
    await app.db.insert(siteSettings).values({ key: SKILLS_SETUP_MODE_KEY, value });
}
const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

beforeAll(async () => {
  for (const [id, name] of [
    [active, "QS active"],
    [other, "QS other"],
    [pending, "QS pending"],
  ] as const)
    await app.db.insert(teams).values({ id, slug: `qs-${id.slice(0, 8)}`, name });
  const admin = new pg.Client({ connectionString: inject("adminUrl") });
  await admin.connect();
  try {
    await admin.query(`SET session_replication_role = replica`);
    await admin.query(`UPDATE teams SET state = 'pending_deletion' WHERE id = $1`, [pending]);
  } finally {
    await admin.end();
  }
});

afterAll(() => setMode(null));
beforeEach(() => setMode(inDays(7)));

const teamIn = (tx: { execute: KaijuDb["execute"] }) =>
  tx
    .execute<{ team: string | null }>(
      sql`SELECT NULLIF(current_setting(${TEAM_ID_SETTING}, true), '') AS team`,
    )
    .then((r) => r.rows[0]?.team ?? null);

describe("withQuickSetupTeam (KOBE-993)", () => {
  it("visits the Workspace with its team set, cleared before it returns", async () => {
    const seen = await withQuickSetupTeam(app.db, active, "test", async (tx, team) => ({
      team: await teamIn(tx),
      name: team.name,
    }));
    expect(seen).toEqual({ team: active, name: "QS active" });
    // The visit's own transaction ended: nothing on the pool carries the team.
    expect(await teamIn(app.db)).toBeNull();
  });

  it("is refused while Setup mode is off, never set or run out", async () => {
    await setMode(null);
    await expect(withQuickSetupTeam(app.db, active, "test", async () => 1)).rejects.toBeInstanceOf(
      SetupModeOffError,
    );
    await setMode(inDays(-1));
    expect((await readSkillsSetupMode(app.db)).on).toBe(false);
    await expect(withQuickSetupTeam(app.db, active, "test", async () => 1)).rejects.toBeInstanceOf(
      SetupModeOffError,
    );
    await setMode("not a time");
    expect(await readSkillsSetupMode(app.db)).toEqual({ on: false, until: null });
  });

  it("takes the team only from teams: unknown, non-working or the Registry are refused", async () => {
    for (const id of [randomUUID(), pending, "not-a-uuid"])
      await expect(withQuickSetupTeam(app.db, id, "test", async () => 1)).rejects.toBeInstanceOf(
        QuickSetupTeamError,
      );
  });

  it("is refused inside another team's transaction", async () => {
    await expect(
      withTeam(app.db, other, (tx) =>
        withQuickSetupTeam(tx as unknown as KaijuDb, active, "test", async () => 1),
      ),
    ).rejects.toThrow(/cannot run inside a team or user transaction/);
  });

  it("holds Setup mode while a visit runs: a turn-off waits for it (review M2)", async () => {
    const admin = new pg.Client({ connectionString: inject("adminUrl") });
    await admin.connect();
    try {
      await withQuickSetupTeam(app.db, active, "test", async () => {
        await admin.query(`SET lock_timeout = '200ms'`);
        await expect(
          admin.query(`DELETE FROM site_settings WHERE key = $1`, [SKILLS_SETUP_MODE_KEY]),
        ).rejects.toMatchObject({ code: "55P03" });
      });
    } finally {
      await admin.end();
    }
    expect((await readSkillsSetupMode(app.db)).on).toBe(true);
  });

  it("lists working Workspaces only", async () => {
    const ids = (await quickSetupTeams(app.db)).map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining([active, other]));
    expect(ids).not.toContain(pending);
  });
});
