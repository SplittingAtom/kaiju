import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { must } from "../testing/sandbox-fixtures.js";

/**
 * KOBE-896 (Smart Starters SS-D, spec docs/specs/smart-starters.md SSD1, SSD5): the admin's
 * preview, Refresh now, hiding a generated suggestion and adding or deleting the admin's own
 * starter. Workspace admins only (`team.models.manage`), audited, inside the Workspace.
 */
let h: Harness;
let as: { admin: TestBrowser; member: TestBrowser; other: TestBrowser };
const team = randomUUID();
const otherTeam = randomUUID();
let adminId = "";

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

async function generated(teamId: string, label: string, members = 3): Promise<string> {
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
     VALUES ($1, 'generated', $2, $2, $3, now()) RETURNING id`,
    [teamId, label, members],
  );
  return must(rows[0], "starter").id;
}

async function curatedEvents() {
  const { rows } = await h.admin.query<{ target: Record<string, unknown>; team_id: string }>(
    `SELECT target, team_id FROM audit_log WHERE action = 'team.smart_starter_curated' ORDER BY seq`,
  );
  return rows;
}

beforeAll(async () => {
  h = await openHarness();
  for (const [id, slug] of [
    [team, "ssd-team"],
    [otherTeam, "ssd-other"],
  ] as const) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [id, slug]);
  }
  adminId = await inTeam(team, "admin@ssd.test", "team_admin");
  await inTeam(team, "member@ssd.test", "member");
  await inTeam(otherTeam, "other@ssd.test", "team_admin");
  as = {
    admin: await signInTo("admin@ssd.test", team),
    member: await signInTo("member@ssd.test", team),
    other: await signInTo("other@ssd.test", otherTeam),
  };
}, 120_000);

afterAll(() => h?.close());

describe("admin routes are for Workspace admins only", () => {
  it("refuses members on every curation route", async () => {
    const id = randomUUID();
    expect((await as.member.get("/v1/team/smart-starters/preview")).status).toBe(403);
    expect((await as.member.post("/v1/team/smart-starters/refresh", {})).status).toBe(403);
    expect((await as.member.post("/v1/team/smart-starters/starters", { label: "x" })).status).toBe(
      403,
    );
    expect(
      (await as.member.put(`/v1/team/smart-starters/starters/${id}/hidden`, { hidden: true }))
        .status,
    ).toBe(403);
    expect((await as.member.delete(`/v1/team/smart-starters/starters/${id}`)).status).toBe(403);
  });
});

describe("preview (SS-D)", () => {
  it("lists starters, hidden ones included, resources with names, and no last refresh yet", async () => {
    const hiddenId = await generated(team, "Draft a weekly status note", 4);
    await h.admin.query(
      `UPDATE smart_starters SET hidden_at = now(), hidden_by = $2 WHERE id = $1`,
      [hiddenId, adminId],
    );
    await generated(team, "Summarise the open tickets", 5);
    await generated(otherTeam, "Not this team's");
    const { rows } = await h.admin.query<{ id: string }>(
      `INSERT INTO projects (team_id, slug, name, created_by) VALUES ($1, 'plan', 'Plan', $2)
       RETURNING id`,
      [team, adminId],
    );
    await h.admin.query(
      `INSERT INTO smart_starter_resources (team_id, kind, project_id, use_count, member_count, last_used_at)
       VALUES ($1, 'project', $2, 7, 3, now())`,
      [team, must(rows[0], "project").id],
    );

    const res = await as.admin.get("/v1/team/smart-starters/preview");
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const body = res.json as {
      settings: unknown;
      last_refresh: unknown;
      starters: { label: string; hidden: boolean; origin: string; member_count: number }[];
      resources: { kind: string; name: string; use_count: number; member_count: number }[];
    };
    expect(body.settings).toEqual({ enabled: false, site_allowed: true, active: false });
    expect(body.last_refresh).toBeNull();
    expect(body.starters.map((s) => [s.label, s.hidden, s.member_count])).toEqual([
      ["Summarise the open tickets", false, 5],
      ["Draft a weekly status note", true, 4],
    ]);
    expect(body.resources).toMatchObject([
      { kind: "project", name: "Plan", use_count: 7, member_count: 3 },
    ]);
  });
});

describe("hide and unhide a generated suggestion (SSD5)", () => {
  it("hides, shows again, audits each change once, and stays in the Workspace", async () => {
    const id = await generated(team, "Chart the monthly signups");
    const before = (await curatedEvents()).length;
    const hide = await as.admin.put(`/v1/team/smart-starters/starters/${id}/hidden`, {
      hidden: true,
    });
    expect(hide.status, JSON.stringify(hide.json)).toBe(200);
    expect(hide.json).toMatchObject({ id, hidden: true });
    const row = await h.admin.query<{ hidden_by: string | null }>(
      `SELECT hidden_by FROM smart_starters WHERE id = $1`,
      [id],
    );
    expect(row.rows[0]?.hidden_by).toBe(adminId);
    // Again: no change, no second event.
    await as.admin.put(`/v1/team/smart-starters/starters/${id}/hidden`, { hidden: true });
    const show = await as.admin.put(`/v1/team/smart-starters/starters/${id}/hidden`, {
      hidden: false,
    });
    expect(show.json).toMatchObject({ id, hidden: false });
    const events = (await curatedEvents()).slice(before);
    expect(events.map((e) => [e.team_id, e.target])).toEqual([
      [team, { starterId: id, change: "hidden" }],
      [team, { starterId: id, change: "unhidden" }],
    ]);

    // Another Workspace's admin cannot reach it.
    expect(
      (await as.other.put(`/v1/team/smart-starters/starters/${id}/hidden`, { hidden: true }))
        .status,
    ).toBe(404);
    expect(
      (await as.admin.put(`/v1/team/smart-starters/starters/not-a-uuid/hidden`, { hidden: true }))
        .status,
    ).toBe(404);
    for (const body of [{}, { hidden: "yes" }, { hidden: true, extra: 1 }]) {
      expect(
        (await as.admin.put(`/v1/team/smart-starters/starters/${id}/hidden`, body)).status,
      ).toBe(400);
    }
  });
});

describe("the admin's own starters (SSD5)", () => {
  it("adds pinned admin starters up to 4, refuses hiding them, deletes them, audited", async () => {
    for (const body of [{}, { label: "" }, { label: "x".repeat(81) }, { label: "a", extra: 1 }]) {
      expect((await as.admin.post("/v1/team/smart-starters/starters", body)).status).toBe(400);
    }
    const made = await as.admin.post("/v1/team/smart-starters/starters", {
      label: "  Plan the next sprint  ",
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const starter = made.json as { id: string };
    expect(made.json).toMatchObject({
      origin: "admin",
      label: "Plan the next sprint",
      prompt: "Plan the next sprint",
      pinned: true,
      member_count: null,
    });
    const own = await h.admin.query<{ created_by: string }>(
      `SELECT created_by FROM smart_starters WHERE id = $1`,
      [starter.id],
    );
    expect(own.rows[0]?.created_by).toBe(adminId);

    const hide = await as.admin.put(`/v1/team/smart-starters/starters/${starter.id}/hidden`, {
      hidden: true,
    });
    expect(hide.status).toBe(409);
    expect(hide.json).toMatchObject({ code: "not_generated" });

    for (const label of ["Two", "Three", "Four"]) {
      const res = await as.admin.post("/v1/team/smart-starters/starters", {
        label,
        prompt: `${label}: help me with `,
      });
      expect(res.status).toBe(201);
    }
    const fifth = await as.admin.post("/v1/team/smart-starters/starters", { label: "Five" });
    expect(fifth.status).toBe(409);
    expect(fifth.json).toMatchObject({ code: "too_many" });

    // The chips serve the four pinned admin starters once the feature is on.
    expect((await as.admin.put("/v1/team/smart-starters", { enabled: true })).status).toBe(200);
    const chips = (await as.member.get("/v1/team/smart-starters/chips")).json as {
      chips: { label: string }[];
    };
    expect(chips.chips.map((c) => c.label).sort()).toEqual([
      "Four",
      "Plan the next sprint",
      "Three",
      "Two",
    ]);

    const generatedId = await generated(team, "Write a release note");
    const refuse = await as.admin.delete(`/v1/team/smart-starters/starters/${generatedId}`);
    expect(refuse.status).toBe(409);
    expect(refuse.json).toMatchObject({ code: "not_admin" });
    expect((await as.other.delete(`/v1/team/smart-starters/starters/${starter.id}`)).status).toBe(
      404,
    );
    const gone = await as.admin.delete(`/v1/team/smart-starters/starters/${starter.id}`);
    expect(gone.status).toBe(200);
    expect((await as.admin.delete(`/v1/team/smart-starters/starters/${starter.id}`)).status).toBe(
      404,
    );
    const changes = (await curatedEvents())
      .filter((e) => e.target.starterId === starter.id)
      .map((e) => e.target.change);
    expect(changes).toEqual(["created", "deleted"]);
  });
});

describe("Refresh now (SSD1)", () => {
  it("refuses while off, refreshes on demand, records the last refresh, then is busy", async () => {
    expect((await as.other.post("/v1/team/smart-starters/refresh", {})).status).toBe(409);
    // The feature is on in `team` (turned on above).
    const ran = await as.admin.post("/v1/team/smart-starters/refresh", {});
    expect(ran.status, JSON.stringify(ran.json)).toBe(200);
    expect(ran.json).toMatchObject({ topics: 0, starters: 0 });
    const again = await as.admin.post("/v1/team/smart-starters/refresh", {});
    expect(again.status).toBe(429);
    expect(again.json).toMatchObject({ code: "refresh_busy" });

    const preview = (await as.admin.get("/v1/team/smart-starters/preview")).json as {
      last_refresh: Record<string, unknown> | null;
    };
    expect(preview.last_refresh).toMatchObject({ trigger: "on_demand", ok: true, starters: 0 });
    const { rows } = await h.admin.query<{ target: Record<string, unknown> }>(
      `SELECT target FROM audit_log WHERE action = 'team.smart_starters_refreshed'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.target).toMatchObject({ trigger: "on_demand" });
  });
});
