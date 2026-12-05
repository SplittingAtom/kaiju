import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EventStreamFixture } from "../testing/event-stream-fixture.js";
import { purgeStaleSmartStarters, SMART_STARTER_STALE_DAYS } from "./smart-starters.js";

/**
 * Smart Starters retention (KOBE-893, spec SS-A): generated starters and popular resource rows
 * not refreshed for 30 days are deleted by the nightly pass; an admin's own starters and fresh
 * rows stay; other Workspaces are untouched; audited with counts only.
 */
const fx = new EventStreamFixture();

beforeAll(() => fx.setup([{}]));
afterAll(() => fx.teardown());

async function workspace() {
  const admin = await fx.person(`sa${randomBytes(2).toString("hex")}`);
  const teamId = await fx.team(`ss-${randomBytes(3).toString("hex")}`, admin, []);
  return { teamId, adminId: admin.id };
}

async function starter(teamId: string, ageDays: number): Promise<void> {
  await fx.admin.query(
    `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
     VALUES ($1, 'generated', 'L', 'P', 3, now() - make_interval(days => $2))`,
    [teamId, ageDays],
  );
}

async function resource(teamId: string, adminId: string, ageDays: number): Promise<void> {
  const { rows } = await fx.admin.query<{ id: string }>(
    `INSERT INTO projects (team_id, slug, name, created_by) VALUES ($1, $2, 'P', $3) RETURNING id`,
    [teamId, `p-${randomBytes(3).toString("hex")}`, adminId],
  );
  await fx.admin.query(
    `INSERT INTO smart_starter_resources (team_id, kind, project_id, use_count, member_count, last_used_at, computed_at)
     VALUES ($1, 'project', $2, 3, 3, now(), now() - make_interval(days => $3))`,
    [teamId, rows[0]?.id, ageDays],
  );
}

const count = async (table: string, teamId: string) =>
  Number(
    (
      await fx.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE team_id = $1`, [
        teamId,
      ])
    ).rows[0]?.n ?? 0,
  );

describe("purgeStaleSmartStarters (KOBE-893)", () => {
  it("deletes generated starters and resource rows older than the window, audited", async () => {
    const a = await workspace();
    const b = await workspace();
    await starter(a.teamId, SMART_STARTER_STALE_DAYS + 1);
    await starter(a.teamId, 1);
    await fx.admin.query(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, pinned, created_by, created_at)
       VALUES ($1, 'admin', 'L', 'P', true, $2, now() - interval '400 days')`,
      [a.teamId, a.adminId],
    );
    await resource(a.teamId, a.adminId, SMART_STARTER_STALE_DAYS + 1);
    await resource(a.teamId, a.adminId, 0);
    await starter(b.teamId, SMART_STARTER_STALE_DAYS + 5);

    expect(await purgeStaleSmartStarters(fx.db, a.teamId)).toEqual({ starters: 1, resources: 1 });
    expect(await count("smart_starters", a.teamId)).toBe(2);
    expect(await count("smart_starter_resources", a.teamId)).toBe(1);
    expect(await count("smart_starters", b.teamId)).toBe(1);
    const { rows } = await fx.admin.query<{ target: unknown; actor_kind: string }>(
      `SELECT target, actor_kind FROM audit_log
        WHERE action = 'retention.smart_starters_purged' AND team_id = $1`,
      [a.teamId],
    );
    expect(rows).toEqual([{ target: { starters: 1, resources: 1 }, actor_kind: "system" }]);

    // Nothing left to purge: no event.
    expect(await purgeStaleSmartStarters(fx.db, a.teamId)).toEqual({ starters: 0, resources: 0 });
  });

  it("stops before a batch when asked", async () => {
    const a = await workspace();
    await starter(a.teamId, SMART_STARTER_STALE_DAYS + 1);
    expect(await purgeStaleSmartStarters(fx.db, a.teamId, { stop: () => true })).toEqual({
      starters: 0,
      resources: 0,
    });
    expect(await count("smart_starters", a.teamId)).toBe(1);
  });
});
