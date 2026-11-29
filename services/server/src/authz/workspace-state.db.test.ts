import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openHarness, type Harness } from "../testing/harness.js";
import type { TestBrowser } from "../testing/browser.js";
import { startGalleryEval } from "../agents/eval/gallery-start.js";
import { addExistingMembers } from "../teams/add-existing.js";
import { removeMember } from "../teams/members.js";
import type { EvalRunner } from "../agents/eval/service.js";
import type { AgentRecord } from "../agents/store.js";

/**
 * KOBE-789 (spec delete-workspace §5.4, ac-1): a Workspace that is not `active` refuses changes
 * with 409 `workspace_pending_deletion`. During the grace period (`pending_deletion`) it stays
 * readable: reads, the member export and the memory export work, and it can still be opened.
 * Once it is being deleted nothing is served from it. Nobody joins it, by invitation or from the
 * Site console.
 */
let h: Harness;
const team = randomUUID();
const ids = { owner: "", alice: "", bob: "" };
const EMAIL = {
  owner: "owner@ws-state.test",
  alice: "alice@ws-state.test",
  bob: "bob@ws-state.test",
};
let alice: TestBrowser;

async function inState(state: string): Promise<void> {
  // The guard's steps (request, approval, grace) are DW-1's tests; here only the state matters.
  await h.admin.query(`SET session_replication_role = replica`);
  try {
    await h.admin.query(`UPDATE teams SET state = $2 WHERE id = $1`, [team, state]);
  } finally {
    await h.admin.query(`SET session_replication_role = origin`);
  }
}

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser(EMAIL.owner, "owner");
  ids.alice = await h.createUser(EMAIL.alice);
  ids.bob = await h.createUser(EMAIL.bob);
  await h.admin.query(`UPDATE users SET email_verified = true`);
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'doomed', 'Doomed')`, [team]);
  // A second Workspace, so the "last Workspace" rule never matters here.
  await h.admin.query(`INSERT INTO teams (slug, name) VALUES ('keeper', 'Keeper')`);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin')`,
    [team, ids.alice],
  );
  alice = await h.signIn(EMAIL.alice);
  expect((await alice.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
  alice.team = team;
});

afterAll(async () => {
  await h?.close();
});

beforeEach(() => inState("active"));

const REFUSED = { status: 409, json: { code: "workspace_pending_deletion" } };

describe("an active Workspace (control)", () => {
  it("takes changes", async () => {
    expect((await alice.post("/v1/threads", {})).status).toBe(201);
  });
});

describe("a Workspace pending deletion is read-only (ac-1)", () => {
  beforeEach(() => inState("pending_deletion"));

  it("serves reads", async () => {
    expect((await alice.get("/v1/threads")).status).toBe(200);
    expect((await alice.get("/v1/team/members")).status).toBe(200);
  });

  it("refuses writes with 409 workspace_pending_deletion and says what still works", async () => {
    const res = await alice.post("/v1/threads", {});
    expect(res).toMatchObject(REFUSED);
    expect(res.json).toMatchObject({ state: "pending_deletion", message: /export/ });
    expect(
      await alice.post("/v1/team/invites", { email: EMAIL.bob, role: "member" }),
    ).toMatchObject(REFUSED);
    expect(await alice.put("/v1/team/settings", {})).toMatchObject(REFUSED);
  });

  it("still serves the member export and the memory export", async () => {
    const zip = await alice.get(`/v1/threads/export?team=${team}`, {
      "sec-fetch-site": "same-origin",
    });
    expect(zip.status, zip.text).toBe(200);
    const memories = await alice.post("/v1/memory/semantic/export", {
      scope: "team",
      format: "json",
    });
    expect(memories.status, memories.text).not.toBe(409);
    expect((await alice.post("/v1/notifications/read", { ids: [] })).status).not.toBe(409);
  });

  it("is listed with its state and can still be opened", async () => {
    const me = await alice.get("/v1/me/teams");
    expect(me.json.teams).toContainEqual(
      expect.objectContaining({ id: team, state: "pending_deletion" }),
    );
    expect((await alice.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
  });

  it("lets nobody join: an open invitation is not accepted", async () => {
    await h.admin.query(
      `INSERT INTO team_invitations (team_id, email, role, invited_by, expires_at)
       VALUES ($1, $2, 'member', $3, now() + interval '1 day')`,
      [team, EMAIL.bob, ids.alice],
    );
    const bob = await h.signIn(EMAIL.bob);
    expect((await bob.post(`/v1/me/invites/${team}/accept`)).status).toBe(404);
    const joined = await h.admin.query(
      `SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2`,
      [team, ids.bob],
    );
    expect(joined.rows).toEqual([]);
    await h.admin.query(`DELETE FROM team_invitations WHERE team_id = $1`, [team]);
  });

  it("refuses member changes from the Site console, but shows the roster", async () => {
    const owner = await h.signIn(EMAIL.owner);
    expect((await owner.get(`/v1/site/teams/${team}/members`)).status).toBe(200);
    expect(
      await owner.post(`/v1/site/teams/${team}/members`, { userIds: [ids.bob], role: "member" }),
    ).toMatchObject(REFUSED);
    const list = await owner.get("/v1/site/teams");
    expect(list.json.teams).toContainEqual(
      expect.objectContaining({ id: team, state: "pending_deletion" }),
    );
  });
});

describe("Site console writes into a Workspace pending deletion (review M3)", () => {
  beforeEach(() => inState("pending_deletion"));

  it("refuses a site admin's egress decision before looking at the request", async () => {
    const owner = await h.signIn(EMAIL.owner);
    const res = await owner.post(
      `/v1/site/egress-ceiling/requests/${team}/${randomUUID()}/decision`,
      { decision: "deny" },
    );
    expect(res).toMatchObject(REFUSED);
  });

  it("re-checks membership changes inside their transaction (review L2)", async () => {
    const db = h.deps.database.db;
    expect(
      await addExistingMembers(db, team, {
        userIds: [ids.bob],
        role: "member",
        actorId: ids.owner,
      }),
    ).toMatchObject({ ok: false, error: "workspace_pending_deletion" });
    expect(await removeMember(db, team, ids.alice)).toMatchObject({
      ok: false,
      error: "workspace_pending_deletion",
    });
  });

  it("refuses a gallery agent's eval there (the run could never finish)", async () => {
    const outcome = await startGalleryEval({
      db: h.deps.database.db,
      runner: { available: true } as unknown as EvalRunner,
      background: h.deps.background,
      userId: ids.alice,
      teamId: team,
      agent: { id: randomUUID(), currentVersion: 1, archivedAt: null } as unknown as AgentRecord,
    });
    expect(outcome).toMatchObject({ ok: false, status: 409, code: "workspace_pending_deletion" });
  });
});

describe.each(["deleting", "deleted"])("a Workspace %s serves nothing", (state) => {
  beforeEach(() => inState(state));

  it("refuses reads and writes alike", async () => {
    expect(await alice.get("/v1/threads")).toMatchObject(REFUSED);
    expect(await alice.post("/v1/threads", {})).toMatchObject(REFUSED);
    const zip = await alice.get(`/v1/threads/export?team=${team}`, {
      "sec-fetch-site": "same-origin",
    });
    expect(zip).toMatchObject(REFUSED);
  });

  it("is not listed and cannot be opened", async () => {
    const me = await alice.get("/v1/me/teams");
    expect(me.json.teams.map((t: { id: string }) => t.id)).not.toContain(team);
    expect(await alice.put("/v1/me/teams/active", { teamId: team })).toMatchObject(REFUSED);
  });
});
