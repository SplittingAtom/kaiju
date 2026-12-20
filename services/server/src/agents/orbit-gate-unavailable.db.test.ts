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
  bob = await h.signIn("bob@noorbit.test");
  expect((await bob.put("/v1/me/teams/active", { teamId: team })).status).toBe(200);
  bob.team = team;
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
});
