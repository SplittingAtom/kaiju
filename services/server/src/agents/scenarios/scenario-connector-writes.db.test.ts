import { describe, expect, it } from "vitest";
import { callTool, fx, useMcpWorld, world, type World } from "../../mcp/mcp.test-helpers.js";
import { piName } from "../../testing/mcp-fixtures.js";

useMcpWorld();

/**
 * KOBE-1032 (spec agent-builder 5.7): "Scenarios never change anything outside their sandbox". At
 * the MCP proxy, a connector tool that writes is skipped in a scenario execution's run even where
 * the same call is allowed in the member's own chat; read tools still run.
 */
async function scenarioRun(w: World): Promise<string> {
  const admin = fx.admin;
  const { rows: run } = await admin.query<{ id: string }>(
    `INSERT INTO agent_scenario_runs (team_id, agent_scope, agent_id, requested_by, draft_revision,
       status, scenarios, estimate, models, progress_total)
     VALUES ($1, 'personal', gen_random_uuid(), $2, 1, 'running',
       '[{"id": "00000000-0000-4000-8000-000000000001", "title": "T", "prompt": "P", "expected": null}]',
       '{}', '{"draft": "fast"}', 1)
     RETURNING id`,
    [w.team, w.owner.id],
  );
  const { rows: thread } = await admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, status, skill_eval, agent_scenario_run_id)
     VALUES ($1, $2, 'running', true, $3) RETURNING id`,
    [w.team, w.owner.id, run[0]?.id],
  );
  const threadId = thread[0]?.id ?? "";
  const { rows: r } = await admin.query<{ id: string }>(
    `INSERT INTO runs (team_id, thread_id, trigger, status, started_at, approval_mode)
     VALUES ($1, $2, 'user', 'running', now(), 'auto') RETURNING id`,
    [w.team, threadId],
  );
  await admin.query(
    `INSERT INTO sandbox_run_leases (team_id, run_id, user_id, thread_id, sandbox_id, slot)
     VALUES ($1, $2, $3, $4::uuid, $5, 'e-' || $4::text)`,
    [w.team, r[0]?.id, w.owner.id, threadId, w.sandboxId],
  );
  return threadId;
}

describe("scenario runs skip connector writes (KOBE-1032)", () => {
  it("skips a write tool in a scenario run that the member's chat may call, and runs reads", async () => {
    const w = await world();
    // Allow-listed for the team: the member's own auto-mode chat runs it without asking.
    await fx.admin.query(`UPDATE runs SET approval_mode = 'auto' WHERE id = $1`, [w.runId]);
    await fx.admin.query(
      `INSERT INTO tool_rules (team_id, scope, effect, tool_glob, created_by)
       VALUES ($1, 'team', 'allow', $2, $3)`,
      [w.team, piName(w.connector.name, "create_issue"), w.owner.id],
    );
    const own = await callTool(w, { tool: "create_issue", tool_call_id: "own-1" });
    expect(own.json).toMatchObject({ decision: "allow" });
    const threadId = await scenarioRun(w);
    const write = await callTool(w, { tool: "create_issue", thread_id: threadId });
    expect(write.json).toMatchObject({ decision: "deny", code: "scenario_connector_write" });
    const read = await callTool(w, { tool: "get_issue", thread_id: threadId });
    expect(read.json).toMatchObject({ decision: "allow" });
  });
});
