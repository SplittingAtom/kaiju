import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openHarness, type Harness } from "../testing/harness.js";
import type { TestBrowser } from "../testing/browser.js";

/**
 * A site with no Orbit evaluator (KOBE-1033, Chris 2026-12-20): a version that widens power or
 * reaches a team or the site is refused ("This site has no Orbit evaluator"); a Site admin may
 * publish it anyway with a reason (audited); a text-only personal change still publishes as Not
 * evaluated.
 */
const ANY = { "if-match": "*" };
let h: Harness;
let bob: TestBrowser;
let bobId = "";
let carol: TestBrowser;
let carolId = "";
const team = randomUUID();

beforeAll(async () => {
  h = await openHarness();
  await h.createUser("owner@noorbit.test", "owner");
  bobId = await h.createUser("bob@noorbit.test");
  await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'noorbit', 'No Orbit')`, [
    team,
  ]);
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'contributor')`,
    [team, bobId],
  );
  carolId = await h.createUser("carol@noorbit.test");
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin')`,
    [team, carolId],
  );
  bob = await h.signIn("bob@noorbit.test");
  expect((await bob.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
  bob.team = team;
  carol = await h.signIn("carol@noorbit.test");
  expect((await carol.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
  carol.team = team;
});

afterAll(async () => {
  await h?.close();
});

async function agent(scope: "team" | "personal", frontmatter: Record<string, unknown> = {}) {
  const res = await bob.post("/v1/agents", {
    scope,
    frontmatter: { name: `A ${randomUUID().slice(0, 6)}`, ...frontmatter },
    prompt: "Help.",
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.agent.id as string;
}

const publish = (id: string, body: Record<string, unknown> = {}) =>
  bob.request("POST", `/v1/agents/${id}/publish`, body, ANY);

describe("no Orbit evaluator (Chris 2026-12-20)", () => {
  it("publishes a text-only personal change as Not evaluated", async () => {
    const id = await agent("personal");
    expect((await publish(id)).status).toBe(201);
    const plan = (await bob.get(`/v1/agents/${id}/publish-plan`)).json;
    expect(plan.orbit).toMatchObject({ available: false });
  });

  it("refuses a widening or a team reach; a Site admin overrides with a reason, audited", async () => {
    const widened = await agent("personal", { approval_mode: "auto" });
    const owned = await agent("team");
    for (const id of [widened, owned]) {
      expect((await bob.get(`/v1/agents/${id}/publish-plan`)).json.orbit.status).toBe(
        "unavailable",
      );
      const res = await publish(id);
      expect(res.status, JSON.stringify(res.json)).toBe(409);
      expect(res.json).toMatchObject({ code: "orbit_unavailable", canOverride: true });
      expect(res.json.message).toMatch(/This site has no Orbit evaluator/);
    }
    expect((await publish(owned, { override: { reason: "Ok" } })).json.code).toBe(
      "override_forbidden",
    );
    await h.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [bobId]);
    const res = await publish(owned, { override: { reason: "No evaluator yet; reviewed" } });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    const check = await h.admin.query(
      `SELECT status, score, override_reason FROM team_agent_version_checks WHERE agent_id = $1`,
      [owned],
    );
    expect(check.rows).toEqual([
      { status: "overridden", score: null, override_reason: "No evaluator yet; reviewed" },
    ]);
    const audit = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'agent.orbit.overridden' AND target->>'agentId' = $1`,
      [owned],
    );
    expect(audit.rows[0]?.target).toMatchObject({ score: null, minimum: 80 });
  });

  it("refuses sharing a version without an override: assign, propose, approve, adopt", async () => {
    await h.admin.query(`DELETE FROM site_roles WHERE user_id = $1`, [bobId]);
    const id = await agent("personal");
    expect((await publish(id)).status).toBe(201);
    // Assign (a contributor) and propose to the site both share v1.
    for (const target of ["team", "site"]) {
      const res = await bob.post(`/v1/agents/${id}/assignments`, { target });
      expect(res.status, JSON.stringify(res.json)).toBe(409);
      expect(res.json).toMatchObject({ code: "orbit_unavailable", version: 1, canOverride: true });
      expect(res.json.message).toMatch(/This site has no Orbit evaluator/);
    }
    // A proposal and an assigned entry made before: approving and adopting share v1 too.
    await h.admin.query(
      `INSERT INTO team_agent_roster (team_id, site_agent_id, state, assigned_by)
       VALUES ($1, $2, 'proposed', $3)`,
      [team, id, bobId],
    );
    const approve = await carol.put(`/v1/team/agent-roster/${id}`, { state: "active" });
    expect(approve.json).toMatchObject({ code: "orbit_unavailable", version: 1 });
    await h.admin.query(
      `UPDATE team_agent_roster SET state = 'active' WHERE team_id = $1 AND site_agent_id = $2`,
      [team, id],
    );
    const adopt = await carol.post(`/v1/team/agent-roster/${id}/adopt`, {});
    expect(adopt.json).toMatchObject({ code: "orbit_unavailable", version: 1 });

    // Only a Site admin overrides the version, with a reason; then it may be shared.
    const notAdmin = await bob.post(`/v1/agents/${id}/versions/1/orbit`, {
      override: { reason: "Reviewed" },
    });
    expect(notAdmin.json.code).toBe("override_forbidden");
    await h.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [bobId]);
    const override = await bob.post(`/v1/agents/${id}/versions/1/orbit`, {
      override: { reason: "Reviewed the prompt and tools" },
    });
    expect(override.status, JSON.stringify(override.json)).toBe(201);
    const audit = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'agent.orbit.overridden' AND target->>'agentId' = $1`,
      [id],
    );
    expect(audit.rows[0]?.target).toMatchObject({
      version: 1,
      overrideReason: "Reviewed the prompt and tools",
    });
    const adopted = await carol.post(`/v1/team/agent-roster/${id}/adopt`, {});
    expect(adopted.status, JSON.stringify(adopted.json)).toBe(201);
    const copy = await h.admin.query(
      `SELECT c.status, c.basis FROM team_agent_version_checks c WHERE c.agent_id = $1`,
      [adopted.json.agent.id],
    );
    expect(copy.rows).toEqual([{ status: "overridden", basis: "adopt" }]);
    const site = await bob.post(`/v1/agents/${id}/assignments`, { target: "site" });
    expect(site.status, JSON.stringify(site.json)).toBe(201);
    await h.admin.query(`DELETE FROM site_roles WHERE user_id = $1`, [bobId]);
  });
});
