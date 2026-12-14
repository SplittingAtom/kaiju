import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import { OPERATION_LIMITS } from "../operation-limits.js";
import { clearLimit, fillLimit } from "../testing/operation-limits.js";

/**
 * KOBE-1005: My Approvals lists the member's own remembered approvals from every Workspace they
 * belong to (each read in its own `withTeam()` transaction), with the Workspace's id and name;
 * never a Workspace they left or one pending deletion, never another member's rules. Revoke and
 * bulk revoke act in the Workspace the `x-kaiju-team` header names, which need not be the active
 * one, with membership re-checked.
 */
let h: Harness;
let mia: TestBrowser;
let otto: TestBrowser;
const ids = { owner: "", mia: "", otto: "" };
const team: Record<"alpha" | "bravo" | "left" | "pending" | "solo", string> = {
  alpha: "",
  bravo: "",
  left: "",
  pending: "",
  solo: "",
};

const LIST = "/v1/me/approvals/remembered";

/** A change sent in `teamId` (the x-kaiju-team header), whatever the session's active team. */
const inTeam = (teamId: string | null) => (teamId === null ? {} : { "x-kaiju-team": teamId });
const revokeOne = (id: string, teamId: string | null) =>
  mia.request("DELETE", `${LIST}/${id}`, undefined, inTeam(teamId));
const revokeMany = (body: unknown, teamId: string) =>
  mia.request("POST", `${LIST}/revoke`, body, inTeam(teamId));

async function createTeam(owner: TestBrowser, slug: string, name: string): Promise<string> {
  const res = await owner.post("/v1/site/teams", { slug, name, adminUserId: ids.otto });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.team.id as string;
}

async function addMember(teamId: string, userId: string): Promise<void> {
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'member')`,
    [teamId, userId],
  );
}

async function rule(teamId: string, userId: string, toolGlob: string): Promise<string> {
  const { rows } = await h.admin.query<{ id: string }>(
    `INSERT INTO tool_rules (team_id, scope, user_id, effect, tool_glob, created_by, remember_scope)
     VALUES ($1, 'user', $2, 'allow', $3, $2, 'forever') RETURNING id`,
    [teamId, userId, toolGlob],
  );
  return rows[0]?.id ?? "";
}

async function count(teamId: string, userId: string): Promise<number> {
  const { rows } = await h.admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM tool_rules WHERE team_id = $1 AND user_id = $2`,
    [teamId, userId],
  );
  return rows[0]?.n ?? 0;
}

async function deletedAudits(teamId: string): Promise<number> {
  const { rows } = await h.admin.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM audit_log
      WHERE team_id = $1 AND action = 'policy.rule.deleted' AND actor_id = $2`,
    [teamId, ids.mia],
  );
  return rows[0]?.n ?? 0;
}

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@ma.test", "owner");
  ids.mia = await h.createUser("mia@ma.test");
  ids.otto = await h.createUser("otto@ma.test");
  const owner = await h.signIn("owner@ma.test");
  team.alpha = await createTeam(owner, "ma-alpha", "Alpha");
  team.bravo = await createTeam(owner, "ma-bravo", "Bravo");
  team.left = await createTeam(owner, "ma-left", "Left behind");
  team.pending = await createTeam(owner, "ma-pending", "Pending");
  team.solo = await createTeam(owner, "ma-solo", "Otto only");
  for (const t of [team.alpha, team.bravo, team.pending]) await addMember(t, ids.mia);
  mia = await h.signIn("mia@ma.test");
  otto = await h.signIn("otto@ma.test");
  const active = await mia.put("/v1/me/teams/active", { teamId: team.alpha });
  expect(active.status, JSON.stringify(active.json)).toBe(200);
}, 120_000);

afterAll(() => h?.close());

describe("GET /v1/me/approvals/remembered", () => {
  it("lists only the caller's own rules from the Workspaces they belong to now", async () => {
    const mine = {
      alpha: await rule(team.alpha, ids.mia, "read"),
      bravo: await rule(team.bravo, ids.mia, "read"),
      stale: await rule(team.bravo, ids.mia, "mcp__gone__tool"),
    };
    await rule(team.alpha, ids.otto, "read"); // another member's
    // A Workspace Mia left: the row stays behind, but she is no longer a member.
    await addMember(team.left, ids.mia);
    await rule(team.left, ids.mia, "read");
    await h.admin.query(`DELETE FROM team_members WHERE team_id = $1 AND user_id = $2`, [
      team.left,
      ids.mia,
    ]);
    // A Workspace pending deletion (MA-4): omitted.
    await rule(team.pending, ids.mia, "read");
    // Past the guard trigger (it wants a requested, approved deletion): only the state matters.
    await h.admin.query(`SET session_replication_role = replica`);
    try {
      await h.admin.query(`UPDATE teams SET state = 'pending_deletion' WHERE id = $1`, [
        team.pending,
      ]);
    } finally {
      await h.admin.query(`SET session_replication_role = origin`);
    }

    const res = await mia.get(LIST);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const rows = res.json.rules as {
      id: string;
      team_id: string;
      team_name: string;
      user_id: string;
      applies: boolean;
      masked: boolean;
    }[];
    expect(rows.map((r) => r.id).sort()).toEqual(Object.values(mine).sort());
    expect(new Set(rows.map((r) => r.user_id))).toEqual(new Set([ids.mia]));
    expect(rows.find((r) => r.id === mine.alpha)).toMatchObject({
      team_id: team.alpha,
      team_name: "Alpha",
      applies: true,
      masked: false,
    });
    expect(rows.find((r) => r.id === mine.bravo)).toMatchObject({
      team_id: team.bravo,
      team_name: "Bravo",
    });
    expect(rows.find((r) => r.id === mine.stale)?.applies).toBe(false);
  });

  it("is empty for a member whose rules are all elsewhere, and needs a session", async () => {
    const res = await otto.get(LIST);
    expect(res.status).toBe(200);
    expect((res.json.rules as { user_id: string }[]).every((r) => r.user_id === ids.otto)).toBe(
      true,
    );
    expect((await h.browser().get(LIST)).status).toBe(401);
  });
});

describe("revoking in a row's Workspace", () => {
  it("revokes one rule in a Workspace that is not the active one", async () => {
    const id = await rule(team.bravo, ids.mia, "write");
    const before = await deletedAudits(team.bravo);
    const res = await revokeOne(id, team.bravo);
    expect(res.status, JSON.stringify(res.json)).toBe(204);
    expect((await mia.get(LIST)).json.rules.map((r: { id: string }) => r.id)).not.toContain(id);
    expect(await deletedAudits(team.bravo)).toBe(before + 1);
  });

  it("answers 404 for another member's rule or a rule of another Workspace", async () => {
    const ottos = await rule(team.alpha, ids.otto, "write");
    expect((await revokeOne(ottos, team.alpha)).status).toBe(404);
    const miasInAlpha = await rule(team.alpha, ids.mia, "write");
    expect((await revokeOne(miasInAlpha, team.bravo)).status).toBe(404);
    expect(await count(team.alpha, ids.otto)).toBeGreaterThan(0);
  });

  it("re-checks membership: refuses a Workspace the caller is not in or left", async () => {
    const id = await rule(team.solo, ids.otto, "write");
    expect((await revokeOne(id, team.solo)).status).toBe(403);
    expect((await revokeOne(id, team.left)).status).toBe(403);
    const pendingRule = await rule(team.pending, ids.mia, "write");
    expect((await revokeOne(pendingRule, team.pending)).status).toBe(409);
  });

  it("requires the Workspace header for a change", async () => {
    const id = await rule(team.bravo, ids.mia, "write");
    const res = await revokeOne(id, null);
    expect(res.status).toBe(400);
    expect(res.json.code).toBe("team_header_required");
  });

  it("revokes several of the caller's rules in one Workspace and answers the count", async () => {
    await h.admin.query(`DELETE FROM tool_rules WHERE team_id = $1 AND user_id = $2`, [
      team.bravo,
      ids.mia,
    ]);
    const a = await rule(team.bravo, ids.mia, "read");
    const b = await rule(team.bravo, ids.mia, "write");
    const elsewhere = await rule(team.alpha, ids.mia, "read");
    const before = await deletedAudits(team.bravo);
    const res = await revokeMany({ ids: [a, b, elsewhere] }, team.bravo);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toEqual({ revoked: 2 });
    expect(await count(team.bravo, ids.mia)).toBe(0);
    expect(await deletedAudits(team.bravo)).toBe(before + 2);
    const left = (await mia.get(LIST)).json.rules.map((r: { id: string }) => r.id);
    expect(left).toContain(elsewhere);
  });

  it("refuses a malformed bulk body", async () => {
    for (const body of [{}, { ids: [] }, { ids: ["not-a-uuid"] }]) {
      expect((await revokeMany(body, team.bravo)).status).toBe(400);
    }
  });
});

describe("rate limits", () => {
  it("limits the list and the changes apart, each with its own message", async () => {
    const list = OPERATION_LIMITS.myApprovalsList;
    const change = OPERATION_LIMITS.myApprovals;
    expect(list.bucket).not.toBe(change.bucket);
    expect(list.message).not.toBe(change.message);
    await fillLimit(h.admin, list, ids.mia);
    const refused = await mia.get(LIST);
    expect(refused.status).toBe(429);
    expect(refused.json).toEqual({ code: "rate_limited", message: list.message });
    // Changes still go through while the list is refused.
    const id = await rule(team.bravo, ids.mia, "read");
    expect((await revokeOne(id, team.bravo)).status).toBe(204);
    await clearLimit(h.admin, list, ids.mia);
    await fillLimit(h.admin, change, ids.mia);
    expect((await mia.get(LIST)).status).toBe(200);
    const blocked = await revokeMany({ ids: [id] }, team.bravo);
    expect(blocked.status).toBe(429);
    expect(blocked.json.message).toBe(change.message);
    await clearLimit(h.admin, change, ids.mia);
  });
});
