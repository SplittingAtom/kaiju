import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-893 (Smart Starters SS-A, spec docs/specs/smart-starters.md): the Site setting
 * (`smartStartersAllowed`, default allowed, SSD7), the Workspace switch (off by default, Workspace
 * admins, audited; turning it off deletes generated rows, SSD8) and the member's own opt-out (SS2).
 */
let h: Harness;
let as: { site: TestBrowser; admin: TestBrowser; member: TestBrowser; other: TestBrowser };
const team = randomUUID();
const otherTeam = randomUUID();
let memberId = "";
let adminId = "";

async function events(action: string) {
  const { rows } = await h.admin.query<{ target: Record<string, unknown>; team_id: string | null }>(
    `SELECT target, team_id FROM audit_log WHERE action = $1 ORDER BY seq`,
    [action],
  );
  return rows;
}

async function inTeam(teamId: string, email: string, role: string): Promise<string> {
  const id = await h.createUser(email);
  await h.admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
    teamId,
    id,
    role,
  ]);
  return id;
}

async function signInTo(email: string, teamId: string): Promise<TestBrowser> {
  const b = await h.signIn(email);
  expect((await b.put("/v1/me/teams/active", { teamId })).status).toBe(200);
  b.team = teamId;
  return b;
}

const count = async (table: string, teamId: string) =>
  Number(
    (
      await h.admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE team_id = $1`, [
        teamId,
      ])
    ).rows[0]?.n ?? 0,
  );

beforeAll(async () => {
  h = await openHarness();
  await h.createUser("site@ss.test", "admin");
  for (const [id, slug] of [
    [team, "ss-team"],
    [otherTeam, "ss-other"],
  ] as const) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [id, slug]);
  }
  adminId = await inTeam(team, "admin@ss.test", "team_admin");
  memberId = await inTeam(team, "member@ss.test", "member");
  await inTeam(otherTeam, "other@ss.test", "member");
  as = {
    site: await h.signIn("site@ss.test"),
    admin: await signInTo("admin@ss.test", team),
    member: await signInTo("member@ss.test", team),
    other: await signInTo("other@ss.test", otherTeam),
  };
}, 120_000);

afterAll(() => h?.close());

describe("Site setting smartStartersAllowed (SS2, SSD7)", () => {
  it("is allowed by default and changed by Site admins only, audited once per change", async () => {
    expect((await as.site.get("/v1/site/settings")).json).toMatchObject({
      smartStartersAllowed: true,
    });
    expect((await as.site.put("/v1/site/settings", { smartStartersAllowed: "no" })).status).toBe(
      400,
    );
    expect((await as.admin.put("/v1/site/settings", { smartStartersAllowed: false })).status).toBe(
      403,
    );
    const off = await as.site.put("/v1/site/settings", { smartStartersAllowed: false });
    expect(off.status, JSON.stringify(off.json)).toBe(200);
    expect(off.json).toMatchObject({ smartStartersAllowed: false });
    await as.site.put("/v1/site/settings", { smartStartersAllowed: false });
    expect(
      (await events("site.settings.updated"))
        .map((e) => e.target)
        .filter((t) => t.setting === "smart_starters_allowed"),
    ).toEqual([{ setting: "smart_starters_allowed", value: false }]);
  });

  it("while it forbids them, a Workspace cannot turn Smart Starters on", async () => {
    const res = await as.admin.put("/v1/team/smart-starters", { enabled: true });
    expect(res.status, JSON.stringify(res.json)).toBe(409);
    expect(res.json).toMatchObject({ code: "smart_starters_not_allowed" });
    expect((await as.member.get("/v1/team/smart-starters")).json).toEqual({
      enabled: false,
      site_allowed: false,
      active: false,
    });
    expect((await as.site.put("/v1/site/settings", { smartStartersAllowed: true })).status).toBe(
      200,
    );
  });
});

describe("Workspace switch (SS2)", () => {
  it("is off by default; members read it, only Workspace admins change it", async () => {
    expect((await as.member.get("/v1/team/smart-starters")).json).toEqual({
      enabled: false,
      site_allowed: true,
      active: false,
    });
    expect((await as.member.put("/v1/team/smart-starters", { enabled: true })).status).toBe(403);
    for (const body of [{}, { enabled: "yes" }, { enabled: true, extra: 1 }, null]) {
      const res = await as.admin.put("/v1/team/smart-starters", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.json).toMatchObject({ code: "invalid_request" });
    }
  });

  it("turns on and off, audited only on a change; off deletes generated rows only", async () => {
    const on = await as.admin.put("/v1/team/smart-starters", { enabled: true });
    expect(on.status, JSON.stringify(on.json)).toBe(200);
    expect(on.json).toEqual({ enabled: true, site_allowed: true, active: true });
    await as.admin.put("/v1/team/smart-starters", { enabled: true });
    // Another Workspace is untouched.
    expect((await as.other.get("/v1/team/smart-starters")).json).toMatchObject({ enabled: false });

    await h.admin.query(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
       VALUES ($1, 'generated', 'Sales', 'Summarise sales', 3, now())`,
      [team],
    );
    await h.admin.query(
      `INSERT INTO smart_starters (team_id, origin, label, prompt, pinned, created_by)
       VALUES ($1, 'admin', 'Handbook', 'What does the handbook say?', true, $2)`,
      [team, adminId],
    );
    const off = await as.admin.put("/v1/team/smart-starters", { enabled: false });
    expect(off.json).toEqual({ enabled: false, site_allowed: true, active: false });
    expect(await count("smart_starters", team)).toBe(1);
    const changed = await events("team.smart_starters_changed");
    expect(changed.map((e) => [e.team_id, e.target])).toEqual([
      [team, { enabled: true }],
      [team, { enabled: false, deletedStarters: 1, deletedResources: 0 }],
    ]);
  });
});

describe("member opt-out (SS2)", () => {
  it("is off by default and each member changes only their own, audited", async () => {
    expect((await as.member.get("/v1/team/smart-starters/opt-out")).json).toEqual({
      opted_out: false,
    });
    for (const body of [{}, { opted_out: 1 }, { opted_out: true, user_id: adminId }]) {
      expect((await as.member.put("/v1/team/smart-starters/opt-out", body)).status).toBe(400);
    }
    const out = await as.member.put("/v1/team/smart-starters/opt-out", { opted_out: true });
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    expect(out.json).toEqual({ opted_out: true });
    await as.member.put("/v1/team/smart-starters/opt-out", { opted_out: true });
    // Only the caller's row, only in the active Workspace.
    const { rows } = await h.admin.query<{ team_id: string; user_id: string }>(
      `SELECT team_id, user_id FROM smart_starter_opt_outs`,
    );
    expect(rows).toEqual([{ team_id: team, user_id: memberId }]);
    expect((await as.admin.get("/v1/team/smart-starters/opt-out")).json).toEqual({
      opted_out: false,
    });
    expect((await as.other.get("/v1/team/smart-starters/opt-out")).json).toEqual({
      opted_out: false,
    });

    const back = await as.member.put("/v1/team/smart-starters/opt-out", { opted_out: false });
    expect(back.json).toEqual({ opted_out: false });
    expect(await count("smart_starter_opt_outs", team)).toBe(0);
    expect(
      (await events("team.smart_starters_opt_out_changed")).map((e) => [e.team_id, e.target]),
    ).toEqual([
      [team, { optedOut: true }],
      [team, { optedOut: false }],
    ]);
  });

  it("refuses a signed-out caller", async () => {
    const res = await h.browser().put("/v1/team/smart-starters/opt-out", { opted_out: true });
    expect(res.status).toBe(401);
  });
});
