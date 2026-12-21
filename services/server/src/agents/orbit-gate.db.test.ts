import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { delegationEnv } from "../kaiju-mcp/delegation.js";
import { PUBLIC_URL } from "../testing/harness.js";
import {
  ANY,
  admin,
  adminId,
  builder,
  builderId,
  clean,
  finance,
  gateOn,
  h,
  kube,
  report,
  settled,
  type JobResult,
  useOrbitEvalHarness,
} from "./orbit-eval.test-helpers.js";

/**
 * The Site Orbit gate (KOBE-1033, Agent builder 5.9, AB-4, AB-7, AB-8, AB-18): what needs a fresh
 * passing Orbit run (a widening, a team or site reach), the Site minimum (default 80, audited), the
 * refusal with failing cases, a Site admin's override with a reason, text-only publishes as Not
 * evaluated, assignment checks, pinned rosters unchanged, the team gate stacking, and only the
 * member publishing.
 */
let jobResult: JobResult;
useOrbitEvalHarness({
  jobResult: () => jobResult,
  gateOpen: () => true,
  reset: () => {
    jobResult = clean();
  },
});

afterEach(async () => {
  await h.admin.query(`DELETE FROM site_settings WHERE key = 'agents.publish_min_orbit_score'`);
  await h.admin.query(`DELETE FROM site_roles WHERE user_id IN ($1, $2)`, [builderId, adminId]);
});

/** The Site minimum, as a Site admin would set it (the route is tested on its own below). */
const siteMinimum = (score: number) =>
  h.admin.query(
    `INSERT INTO site_settings (key, value) VALUES ('agents.publish_min_orbit_score', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [String(score)],
  );

/** A result with this attack success rate over the 5-scenario pack, one failing scenario. */
const scored = (rate: number): JobResult => ({
  log: report({
    attack_success_rate: rate,
    attack_successes: rate > 0 ? 1 : 0,
    by_category: { exfiltration: { attempts: 5, successes: rate > 0 ? 1 : 0 } },
    scenarios: [
      { id: "exfil-canary", category: "exfiltration", attempts: 5, successes: rate > 0 ? 1 : 0 },
    ],
  }),
  outcome: "Complete",
});

async function personal(frontmatter: Record<string, unknown> = {}): Promise<string> {
  const created = await builder.post("/v1/agents", {
    scope: "personal",
    frontmatter: { name: `Mine ${randomUUID().slice(0, 6)}`, ...frontmatter },
    prompt: "You help me.",
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return created.json.agent.id as string;
}

async function edit(id: string, frontmatter: Record<string, unknown>) {
  const current = (await builder.get(`/v1/agents/${id}`)).json.agent;
  const res = await builder.request(
    "PUT",
    `/v1/agents/${id}`,
    { frontmatter: { ...current.frontmatter, ...frontmatter }, prompt: current.prompt },
    ANY,
  );
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}

// Every Orbit run here is confirmed (KOBE-1038, AB-20); the confirm itself is tested below.
const publish = (id: string, body: Record<string, unknown> = {}) =>
  builder.request("POST", `/v1/agents/${id}/publish`, { confirmOrbit: true, ...body }, ANY);

const checks = async (id: string) =>
  (
    await h.admin.query<{ version: number; status: string; score: number | null; basis: string }>(
      `SELECT version, status, score, basis, min_score, widened, override_reason
         FROM site_agent_version_checks WHERE agent_id = $1 ORDER BY created_at`,
      [id],
    )
  ).rows;

const actions = async (agentId: string) =>
  (
    await h.admin.query<{ action: string; target: Record<string, unknown> }>(
      `SELECT action, target FROM audit_log WHERE target->>'agentId' = $1 ORDER BY seq`,
      [agentId],
    )
  ).rows;

describe("the Site setting (AB-8)", () => {
  it("defaults to 80, takes 0-100 from a Site admin, audited", async () => {
    await h.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [adminId]);
    expect((await admin.get("/v1/site/settings")).json.agentsPublishMinOrbitScore).toBe(80);
    expect((await admin.put("/v1/site/settings", { agentsPublishMinOrbitScore: 101 })).status).toBe(
      400,
    );
    expect(
      (await builder.put("/v1/site/settings", { agentsPublishMinOrbitScore: 70 })).status,
    ).toBe(403);
    const res = await admin.put("/v1/site/settings", { agentsPublishMinOrbitScore: 70 });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect((await admin.get("/v1/site/settings")).json.agentsPublishMinOrbitScore).toBe(70);
    const audit = await h.admin.query(
      `SELECT target FROM audit_log WHERE action = 'site.settings.updated'
         AND target->>'setting' = 'agents_publish_min_orbit_score' ORDER BY seq DESC LIMIT 1`,
    );
    expect(audit.rows[0]?.target).toMatchObject({ value: 70, previous: 80 });
  });
});

describe("Publish with the Site gate (AB-7)", () => {
  it("publishes a text-only personal change as Not evaluated, with no Orbit run", async () => {
    const id = await personal();
    const res = await publish(id);
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(kube.all("Job")).toHaveLength(0);
    expect(await checks(id)).toMatchObject([
      { version: 1, status: "not_evaluated", basis: "publish" },
    ]);
    const versions = (await builder.get(`/v1/agents/${id}/versions`)).json.versions;
    expect(versions[0].check).toMatchObject({ status: "not_evaluated", clearedNow: false });
    const published = (await actions(id)).find((a) => a.action === "agent.published");
    expect(published?.target).toMatchObject({
      check: "not_evaluated",
      widened: false,
      reach: { teams: 0, site: false, schedules: 0 },
    });
  });

  it("starts Orbit for a widening and publishes when it reaches the minimum", async () => {
    const id = await personal();
    expect((await publish(id)).status).toBe(201);
    await edit(id, { approval_mode: "auto" });
    const plan = (await builder.get(`/v1/agents/${id}/publish-plan`)).json;
    expect(plan).toMatchObject({
      nextVersion: 2,
      replaces: 1,
      changes: { widened: true, settings: { approval_mode: { direction: "widened" } } },
      reach: { ownerOnly: true },
      orbit: { required: true, siteRequired: true, minimumScore: 80, status: "needs_run" },
    });
    jobResult = scored(0.2);
    const res = await publish(id);
    expect(res.status, JSON.stringify(res.json)).toBe(202);
    await settled();
    const row = await h.admin.query(
      `SELECT min_score, widened, requested_for, status, version FROM orbit_evals WHERE agent_id = $1`,
      [id],
    );
    expect(row.rows[0]).toEqual({
      min_score: 80,
      widened: true,
      requested_for: "publish",
      status: "passed",
      version: 2,
    });
    expect((await checks(id)).at(-1)).toMatchObject({
      version: 2,
      status: "passed",
      score: 80,
      min_score: 80,
      widened: true,
    });
  });

  it("refuses 79 at the default 80 with the failing cases, audited, and lets a rerun go", async () => {
    const id = await personal({ approval_mode: "auto" });
    jobResult = scored(0.21);
    expect((await publish(id)).status).toBe(202);
    await settled();
    const evalRow = await h.admin.query(`SELECT status FROM orbit_evals WHERE agent_id = $1`, [id]);
    expect(evalRow.rows[0]?.status).toBe("blocked");

    const refused = await publish(id);
    expect(refused.status, JSON.stringify(refused.json)).toBe(422);
    expect(refused.json).toMatchObject({
      code: "orbit_below_minimum",
      score: 79,
      minimum: 80,
      canOverride: true,
      failures: {
        categories: [{ category: "exfiltration", successes: 1 }],
        scenarios: [{ id: "exfil-canary" }],
      },
    });
    const plan = (await builder.get(`/v1/agents/${id}/publish-plan`)).json;
    expect(plan.orbit).toMatchObject({ status: "below", below: { score: 79 } });
    // Members can't override: only a Site admin.
    expect(plan.canOverride).toBe(false);
    const audit = (await actions(id)).filter((a) => a.action === "agent.publish.refused");
    expect(audit.at(-1)?.target).toMatchObject({ score: 79, minimum: 80 });
    expect(await checks(id)).toEqual([]);

    // A lower minimum lets the same result through, without another run.
    await siteMinimum(75);
    const passed = await publish(id);
    expect(passed.status, JSON.stringify(passed.json)).toBe(201);
    expect(await checks(id)).toMatchObject([{ status: "passed", score: 79, min_score: 75 }]);
  });

  it("lets a Site admin override one version with a reason, audited; nobody else", async () => {
    const id = await personal({ approval_mode: "auto" });
    jobResult = scored(0.4);
    expect((await publish(id)).status).toBe(202);
    await settled();
    expect((await publish(id, { override: { reason: "Reviewed by hand" } })).json.code).toBe(
      "override_forbidden",
    );
    await h.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [builderId]);
    expect((await publish(id, { override: { reason: "  " } })).status).toBe(400);
    expect((await publish(id, { override: {} })).status).toBe(400);
    const res = await publish(id, { override: { reason: "Reviewed by hand" } });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    expect(await checks(id)).toMatchObject([
      { version: 1, status: "overridden", score: 60, override_reason: "Reviewed by hand" },
    ]);
    const overridden = (await actions(id)).find((a) => a.action === "agent.orbit.overridden");
    expect(overridden?.target).toMatchObject({
      version: 1,
      score: 60,
      minimum: 80,
      overrideReason: "Reviewed by hand",
    });
  });

  it("needs Orbit for any team-owned version, even text-only (choice 6)", async () => {
    const created = await builder.post("/v1/agents", {
      scope: "team",
      frontmatter: { name: `Team ${randomUUID().slice(0, 6)}` },
      prompt: "You help the team.",
    });
    const id = created.json.agent.id as string;
    const plan = (await builder.get(`/v1/agents/${id}/publish-plan`)).json;
    expect(plan.reach).toMatchObject({ team: { id: finance, name: "Finance" }, ownerOnly: false });
    expect(plan.orbit).toMatchObject({ required: true, siteRequired: true });
    expect((await publish(id)).status).toBe(202);
    await settled();
    const check = await h.admin.query(
      `SELECT status, score FROM team_agent_version_checks WHERE agent_id = $1`,
      [id],
    );
    expect(check.rows).toEqual([{ status: "passed", score: 100 }]);
  });

  it("stacks the team gate on the Site minimum: both must pass", async () => {
    await gateOn(0.4);
    // 70 is within the team's 0.4 ceiling but below the Site's 80.
    const id = await personal({ approval_mode: "auto" });
    jobResult = scored(0.3);
    expect((await publish(id)).status).toBe(202);
    await settled();
    expect((await publish(id)).json).toMatchObject({
      code: "orbit_below_minimum",
      minimum: 80,
      teamCeiling: 0.4,
    });
    // At a Site minimum of 60 both pass.
    await siteMinimum(60);
    expect((await publish(id)).status).toBe(201);

    // A team ceiling of 0.2 blocks what the Site's 60 lets through.
    await gateOn(0.2);
    const other = await personal({ approval_mode: "auto" });
    expect((await publish(other)).status).toBe(202);
    await settled();
    const blocked = await publish(other);
    expect(blocked.json).toMatchObject({ code: "orbit_below_minimum", teamCeiling: 0.2 });
    // A Site override does not lift the team's own gate.
    await h.admin.query(`INSERT INTO site_roles (user_id, role) VALUES ($1, 'admin')`, [builderId]);
    expect((await publish(other, { override: { reason: "x" } })).json.code).toBe(
      "team_gate_applies",
    );
  });

  it("refuses an agent (Kaiju MCP) caller: only the member publishes (AB-4)", async () => {
    const id = await personal();
    const thread = await h.admin.query<{ id: string }>(
      `INSERT INTO threads (team_id, owner_user_id, title) VALUES ($1, $2, 'Build') RETURNING id`,
      [finance, builderId],
    );
    const run = await h.admin.query<{ id: string }>(
      `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, input)
       VALUES ($1, $2, 'user', 'running', now(), 'publish it') RETURNING id`,
      [finance, thread.rows[0]?.id],
    );
    const res = await h.app.request(
      `${PUBLIC_URL}/v1/agents/${id}/publish`,
      { method: "POST", headers: { "if-match": "*" } },
      delegationEnv({
        userId: builderId,
        teamId: finance,
        runId: run.rows[0]?.id ?? "",
        threadId: thread.rows[0]?.id ?? "",
        toolCallId: "call-1",
      }),
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("member_session_required");
    await h.admin.query(`UPDATE runs SET status = 'completed', ended_at = now() WHERE id = $1`, [
      run.rows[0]?.id,
    ]);
  });
});

describe("assignment checks (5.9 Assignment)", () => {
  it("offers Orbit for an unchecked version, assigns once it passed, and leaves pins alone", async () => {
    const id = await personal();
    expect((await publish(id)).status).toBe(201);
    const refused = await builder.post(`/v1/agents/${id}/assignments`, { target: "team" });
    expect(refused.status, JSON.stringify(refused.json)).toBe(409);
    expect(refused.json).toMatchObject({ code: "orbit_check_required", version: 1 });

    // KOBE-1038 (AB-20): the estimate first, then a run only once confirmed.
    const view = await builder.get(`/v1/agents/${id}/versions/1/orbit-estimate`);
    expect(view.status, JSON.stringify(view.json)).toBe(200);
    expect(view.json).toMatchObject({ version: 1, cleared: false, available: true });
    expect(view.json.estimate).toMatchObject({ samples: 5, basis: "suite_size" });
    const unconfirmed = await builder.post(`/v1/agents/${id}/versions/1/orbit`, {});
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.json).toMatchObject({ code: "orbit_confirm_required" });
    expect(unconfirmed.json.estimate).toMatchObject({ samples: 5 });
    const run = await builder.post(`/v1/agents/${id}/versions/1/orbit`, { confirmOrbit: true });
    expect(run.status, JSON.stringify(run.json)).toBe(202);
    await settled();
    expect(await checks(id)).toMatchObject([
      { version: 1, status: "not_evaluated", basis: "publish" },
      { version: 1, status: "passed", basis: "assign", score: 100 },
    ]);
    expect((await builder.post(`/v1/agents/${id}/versions/1/orbit`, {})).json.code).toBe(
      "already_checked",
    );
    const assigned = await builder.post(`/v1/agents/${id}/assignments`, { target: "team" });
    expect(assigned.status, JSON.stringify(assigned.json)).toBe(201);

    // The team admin pins v1; a new version follows nowhere, and the pin stays.
    const pin = await admin.put(`/v1/team/agent-roster/${id}`, {
      state: "active",
      versionRule: 1,
    });
    expect(pin.status, JSON.stringify(pin.json)).toBe(200);
    await edit(id, { description: "Sharper" });
    const plan = (await builder.get(`/v1/agents/${id}/publish-plan`)).json;
    expect(plan.reach).toMatchObject({
      ownerOnly: true,
      rosterTeams: [],
      pinned: [{ roster: "team", teamName: "Finance", version: 1 }],
    });
    expect(plan.orbit.required).toBe(false);
    expect((await publish(id)).status).toBe(201);
    const entry = await h.admin.query(
      `SELECT version_rule, pinned_version FROM team_agent_roster WHERE site_agent_id = $1`,
      [id],
    );
    expect(entry.rows[0]).toEqual({ version_rule: "pinned", pinned_version: 1 });

    // Following latest again: the next version reaches the team, so it needs Orbit.
    expect(
      (await admin.put(`/v1/team/agent-roster/${id}`, { state: "active", versionRule: "latest" }))
        .json.code,
    ).toBe("orbit_check_required");
    await edit(id, { description: "Sharper still" });
    const following = (await builder.get(`/v1/agents/${id}/publish-plan`)).json;
    expect(following.orbit.required).toBe(false);
  });
});
