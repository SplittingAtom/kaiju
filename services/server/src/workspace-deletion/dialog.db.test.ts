import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql, withTeam } from "@kaiju/db";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-791 (DW-4, spec delete-workspace §5.3, §5.15): what `GET …/deletion` gives the Site
 * console's Delete dialog: counts, the people left with no Workspace, the grace period's end date,
 * blockers, and actions only for the people the approval rule allows (ac-1, ac-3). The Site team
 * list carries each Workspace's state and dates for the state column and the Deleted filter.
 */
let h: Harness;
let as: { owner: TestBrowser; a1: TestBrowser; a2: TestBrowser };
const ids: Record<string, string> = {};
let teamA = "";
let teamB = "";

const REASON = "The project ended and the data is archived elsewhere.";
const path = (team: string, step = "") => `/v1/site/teams/${team}/deletion${step}`;

async function createTeam(slug: string, adminUserId: string): Promise<string> {
  const res = await as.owner.post("/v1/site/teams", { slug, name: `Team ${slug}`, adminUserId });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.team.id as string;
}

async function addMember(teamId: string, userId: string) {
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
    [teamId, userId],
  );
}

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@dw4.test", "owner");
  ids.a1 = await h.createUser("a1@dw4.test", "admin");
  ids.a2 = await h.createUser("a2@dw4.test", "admin");
  ids.alone = await h.createUser("alone@dw4.test");
  ids.both = await h.createUser("both@dw4.test");
  ids.wsadmin = await h.createUser("wsadmin@dw4.test");
  as = {
    owner: await h.signIn("owner@dw4.test"),
    a1: await h.signIn("a1@dw4.test"),
    a2: await h.signIn("a2@dw4.test"),
  };
  teamA = await createTeam("dw4-a", ids.wsadmin);
  teamB = await createTeam("dw4-b", ids.wsadmin);
  await addMember(teamA, ids.alone);
  await addMember(teamA, ids.both);
  await addMember(teamB, ids.both);
  const db = h.deps.database.db;
  await withTeam(db, teamA, async (tx) => {
    for (const title of ["one", "two"]) {
      await tx.execute(sql`
        INSERT INTO threads (team_id, owner_user_id, title) VALUES (${teamA}, ${ids.alone}, ${title})`);
    }
    await tx.execute(sql`
      INSERT INTO schedules (team_id, user_id, agent_id, prompt, recurrence, tz, active, next_due_at)
      VALUES (${teamA}, ${ids.alone}, gen_random_uuid(), 'Daily', '{"kind":"daily","at":"08:00"}'::jsonb,
              'UTC', true, now() + interval '1 day')`);
  });
}, 120_000);

afterAll(() => h?.close());

describe("the Delete dialog's summary (ac-1)", () => {
  it("counts what the Workspace holds and lists who would be left with no Workspace", async () => {
    const res = await as.a1.get(path(teamA));
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const d = res.json.deletion;
    expect(d.summary).toMatchObject({
      members: 3,
      threads: 2,
      schedules: 1,
      projects: 0,
      agents: 0,
      files: 0,
      bytes: 0,
    });
    // wsadmin is also in dw4-b, as is "both": only "alone" has nowhere else to go.
    expect(d.summary.leftWithoutWorkspace).toEqual([
      { id: ids.alone, name: expect.any(String), email: "alone@dw4.test" },
    ]);
    expect(d.blockers).toEqual([]);
  });

  it("shows the grace period and the end date it would have if approved now", async () => {
    const before = Date.now();
    const d = (await as.a1.get(path(teamA))).json.deletion;
    expect(d.grace.days).toBe(30);
    const ends = Date.parse(d.grace.endsAt);
    expect(ends - before).toBeGreaterThan(29.9 * 86_400_000);
    expect(ends - before).toBeLessThan(30.1 * 86_400_000);
  });
});

describe("actions only for the people the rule allows (ac-3)", () => {
  it("two Site admins: the requester may withdraw but not approve while a second admin exists", async () => {
    const asked = await as.a1.post(path(teamA), { reason: REASON, slug: "dw4-a" });
    expect(asked.status, JSON.stringify(asked.json)).toBe(201);
    expect(asked.json.deletion.actions).toEqual({
      request: false,
      approve: false,
      deny: false,
      withdraw: true,
      cancel: false,
      confirm: false,
    });
    const other = (await as.a2.get(path(teamA))).json.deletion;
    expect(other.actions).toMatchObject({ approve: true, deny: true, withdraw: false });
    expect(other.request).toMatchObject({ requestedBy: { id: ids.a1 }, reason: REASON });
    expect((await as.a1.post(path(teamA, "/withdraw"))).status).toBe(200);
  });

  it("Site owner only: Site admins see no request, approve or deny; the owner does", async () => {
    expect(
      (await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "owner_only" })).status,
    ).toBe(200);
    try {
      const admin = (await as.a1.get(path(teamA))).json.deletion;
      expect(admin.rule).toBe("owner_only");
      expect(admin.actions.request).toBe(false);
      const owner = (await as.owner.get(path(teamA))).json.deletion;
      expect(owner.actions.request).toBe(true);
      expect((await as.owner.post(path(teamA), { reason: REASON, slug: "dw4-a" })).status).toBe(
        201,
      );
      // The owner approves their own request under this rule; Site admins may not.
      expect((await as.owner.get(path(teamA))).json.deletion.actions).toMatchObject({
        approve: true,
        withdraw: true,
      });
      expect((await as.a1.get(path(teamA))).json.deletion.actions).toMatchObject({
        approve: false,
        deny: false,
      });
      const approved = await as.owner.post(path(teamA, "/approve"), { slug: "dw4-a" });
      expect(approved.status, JSON.stringify(approved.json)).toBe(200);
      const pending = approved.json.deletion;
      // The approver's view: the summary recomputed, the stored end date, cancel for everyone.
      expect(pending.summary.members).toBe(3);
      expect(pending.grace.endsAt).toBe(pending.approval.deleteAfter);
      expect(pending.approval.confirmationNeeded).toBe(false);
      expect((await as.a1.get(path(teamA))).json.deletion.actions).toMatchObject({
        cancel: true,
        confirm: false,
      });
    } finally {
      await as.a2.post(path(teamA, "/cancel"), { reason: REASON });
      await as.owner.put("/v1/site/settings", { workspaceDeletionRule: "two_admins" });
    }
  });

  it("names the last-Workspace blocker while the other Workspace is pending deletion", async () => {
    expect((await as.a1.post(path(teamA), { reason: REASON, slug: "dw4-a" })).status).toBe(201);
    expect((await as.a2.post(path(teamA, "/approve"), { slug: "dw4-a" })).status).toBe(200);
    try {
      const d = (await as.a1.get(path(teamB))).json.deletion;
      expect(d.blockers).toContain("last_workspace");
      // Its people have no other working Workspace either: A is going away.
      expect(
        (d.summary.leftWithoutWorkspace as { email: string }[]).map((p) => p.email).sort(),
      ).toEqual(["both@dw4.test", "wsadmin@dw4.test"]);
    } finally {
      expect((await as.a1.post(path(teamA, "/cancel"), { reason: REASON })).status).toBe(200);
    }
  });
});

describe("the Site team list (state column, Deleted filter)", () => {
  it("carries each Workspace's state, request and end date", async () => {
    expect((await as.a1.post(path(teamA), { reason: REASON, slug: "dw4-a" })).status).toBe(201);
    let list = (await as.a2.get("/v1/site/teams")).json.teams as Record<string, unknown>[];
    expect(list.find((t) => t.id === teamA)).toMatchObject({
      state: "active",
      deletionRequested: true,
      deleteAfter: null,
      deletedAt: null,
    });
    expect((await as.a2.post(path(teamA, "/approve"), { slug: "dw4-a" })).status).toBe(200);
    try {
      list = (await as.a2.get("/v1/site/teams")).json.teams as Record<string, unknown>[];
      const row = list.find((t) => t.id === teamA);
      expect(row).toMatchObject({ state: "pending_deletion", deletionRequested: true });
      expect(typeof row?.deleteAfter).toBe("string");
      expect(list.find((t) => t.id === teamB)).toMatchObject({
        state: "active",
        deletionRequested: false,
      });
    } finally {
      expect((await as.a2.post(path(teamA, "/cancel"), { reason: REASON })).status).toBe(200);
    }
  });
});

describe("what members see during the grace period (ac-4)", () => {
  it("lists the Workspace with its end date in the switcher and the Team console", async () => {
    const wsadmin = await h.signIn("wsadmin@dw4.test");
    expect((await wsadmin.put("/v1/me/teams/active", { teamId: teamA })).status).toBe(200);
    wsadmin.team = teamA;
    const before = (await wsadmin.get("/v1/team")).json;
    expect(before.team).toMatchObject({ id: teamA, state: "active", deleteAfter: null });

    expect((await as.a1.post(path(teamA), { reason: REASON, slug: "dw4-a" })).status).toBe(201);
    const approved = await as.a2.post(path(teamA, "/approve"), { slug: "dw4-a" });
    expect(approved.status).toBe(200);
    const deleteAfter = approved.json.deletion.approval.deleteAfter as string;
    try {
      const mine = (await wsadmin.get("/v1/me/teams")).json.teams as Record<string, unknown>[];
      expect(mine.find((t) => t.id === teamA)).toMatchObject({
        state: "pending_deletion",
        deleteAfter,
      });
      expect(mine.find((t) => t.id === teamB)).toMatchObject({
        state: "active",
        deleteAfter: null,
      });
      const team = (await wsadmin.get("/v1/team")).json;
      expect(team.team).toMatchObject({ id: teamA, state: "pending_deletion", deleteAfter });
    } finally {
      expect((await as.a1.post(path(teamA, "/cancel"), { reason: REASON })).status).toBe(200);
    }
  });
});

/** Superuser writes that skip the guards' triggers: test setup only. */
async function raw(text: string, params: unknown[] = []) {
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(text, params);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

describe("actions never offer what the guard refuses (review g163 M1, L1, L2)", () => {
  it("offers no request or approval while a legal hold placed after the request stands", async () => {
    expect((await as.a1.post(path(teamA), { reason: REASON, slug: "dw4-a" })).status).toBe(201);
    await raw(
      `INSERT INTO legal_holds (id, team_id, reason, placed_by) VALUES ('00000000-0000-4000-8000-0000000000a1', $1, 'matter', $2)`,
      [teamA, ids.owner],
    );
    try {
      const d = (await as.a2.get(path(teamA))).json.deletion;
      expect(d.blockers).toContain("legal_hold");
      expect(d.actions).toMatchObject({ approve: false, deny: true });
      expect((await as.a2.get(path(teamB))).json.deletion.actions.request).toBe(true);
    } finally {
      await raw(`DELETE FROM legal_holds WHERE id = '00000000-0000-4000-8000-0000000000a1'`);
    }
    expect((await as.a2.get(path(teamA))).json.deletion.actions.approve).toBe(true);
    expect((await as.a1.post(path(teamA, "/withdraw"))).status).toBe(200);
  });

  it("offers no request on a Workspace a hold covers", async () => {
    await raw(
      `INSERT INTO legal_holds (id, team_id, reason, placed_by) VALUES ('00000000-0000-4000-8000-0000000000a2', $1, 'matter', $2)`,
      [teamA, ids.owner],
    );
    try {
      expect((await as.a1.get(path(teamA))).json.deletion.actions.request).toBe(false);
    } finally {
      await raw(`DELETE FROM legal_holds WHERE id = '00000000-0000-4000-8000-0000000000a2'`);
    }
  });

  it("offers no approval once the requester may no longer request", async () => {
    expect((await as.a1.post(path(teamA), { reason: REASON, slug: "dw4-a" })).status).toBe(201);
    await raw(`DELETE FROM site_roles WHERE user_id = $1`, [ids.a1]);
    try {
      const d = (await as.a2.get(path(teamA))).json.deletion;
      expect(d.request.requesterMayAct).toBe(false);
      expect(d.actions).toMatchObject({ approve: false, deny: true });
    } finally {
      await raw(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [ids.a1]);
    }
    expect((await as.a1.post(path(teamA, "/withdraw"))).status).toBe(200);
  });

  it("offers no confirmation while another hold is still active", async () => {
    expect((await as.a1.post(path(teamA), { reason: REASON, slug: "dw4-a" })).status).toBe(201);
    expect((await as.a2.post(path(teamA, "/approve"), { slug: "dw4-a" })).status).toBe(200);
    // One hold released during the grace period, another still in force.
    await raw(
      `INSERT INTO legal_holds (id, team_id, reason, placed_by, status, approved_by, approved_at,
                                released_by, released_at)
       VALUES ('00000000-0000-4000-8000-0000000000a3', $1, 'old', $2, 'released', $3, now(),
               $3, now() + interval '1 second')`,
      [teamA, ids.owner, ids.a1],
    );
    await raw(
      `INSERT INTO legal_holds (id, team_id, reason, placed_by) VALUES ('00000000-0000-4000-8000-0000000000a4', $1, 'new', $2)`,
      [teamA, ids.owner],
    );
    try {
      const held = (await as.a1.get(path(teamA))).json.deletion;
      expect(held.approval.confirmationNeeded).toBe(true);
      expect(held.blockers).toEqual(["legal_hold"]);
      expect(held.actions.confirm).toBe(false);
      await raw(`DELETE FROM legal_holds WHERE id = '00000000-0000-4000-8000-0000000000a4'`);
      expect((await as.a1.get(path(teamA))).json.deletion.actions.confirm).toBe(true);
    } finally {
      await raw(
        `DELETE FROM legal_holds WHERE id::text LIKE '00000000-0000-4000-8000-0000000000a%'`,
      );
      expect((await as.a1.post(path(teamA, "/cancel"), { reason: REASON })).status).toBe(200);
    }
  });
});
