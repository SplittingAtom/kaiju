import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  AGENT_SCENARIO_EXPECTED_MAX,
  AGENT_SCENARIO_PROMPT_MAX,
  AGENT_SCENARIO_TITLE_MAX,
  AGENT_SCENARIOS_MAX,
  sql,
  withTeam,
  type KaijuDb,
  type TeamRole,
} from "@kaiju/db";
import { agentScenarioSchema } from "@kaiju/agent-file";
import { splitAppContext } from "@kaiju/protocol";
import type { AgentAccess } from "../access.js";
import type { TeamVariables } from "../../authz/middleware.js";
import { inLocation, type AgentLocation, type AgentRecord } from "../store.js";
import { invalidRequest, parseBody } from "../../http/request.js";
import { messageText } from "../../threads/messages.js";
import { closeScenarioRun } from "./runs-store.js";
import { quoted, reviseScenarios, type ScenarioChangeError } from "./revise.js";
import { estimateScenarioRun, startScenarioRun, type ScenarioRefusal } from "./start.js";
import {
  createScenario,
  deleteScenario,
  listScenarios,
  scenariosById,
  scenarioView,
  updateScenario,
} from "./store.js";

// Scenario routes (KOBE-1032, spec agent-builder 5.7, AB-6, AB-20, AB-21) under /v1/agents/:id:
//   GET    /scenarios                      the agent's scenarios (readers of the definition)
//   POST   /scenarios                      add one (editors; the 26th is refused)
//   PUT    /scenarios/:sid                 change one
//   DELETE /scenarios/:sid                 remove one
//   POST   /scenarios/from-thread          Save as scenario: a proposal from the member's own
//                                          message in a test chat of this agent (nothing saved)
//   POST   /scenarios/estimate             ≈ $X, ≈ N min before Run (nothing spent)
//   POST   /scenarios/runs                 Run / Run all / Compare with vN: needs the estimate
//   GET    /scenarios/runs                 this Workspace's runs of the agent
//   GET    /scenarios/runs/:runId          one run with its results
//   POST   /scenarios/runs/:runId/cancel   the requester stops it
// Writes and runs need the right to edit the agent (team agents: their builder or a team admin;
// personal ones: the owner). Runs are this Workspace's, billed to whoever starts them.

export interface ScenarioRouteDeps {
  readonly db: KaijuDb;
  readonly resolve: (c: Context) => Promise<{
    readonly agent: AgentRecord;
    readonly location: AgentLocation;
    readonly access: AgentAccess;
  } | null>;
  readonly teamId: (c: Context) => string;
  readonly userId: (c: Context) => string;
  readonly role: (c: Context) => TeamRole;
}

const uuid = z.uuid();
const title = z.string().trim().min(1).max(AGENT_SCENARIO_TITLE_MAX);
const promptText = z.string().trim().min(1).max(AGENT_SCENARIO_PROMPT_MAX);
const expectedText = z.string().trim().min(1).max(AGENT_SCENARIO_EXPECTED_MAX);
const position = z
  .number()
  .int()
  .min(0)
  .max(AGENT_SCENARIOS_MAX - 1);

export const scenarioCreateSchema = z.strictObject({
  title,
  prompt: promptText,
  expected: expectedText.optional(),
  position: position.optional(),
});
export const scenarioUpdateSchema = z
  .strictObject({
    title: title.optional(),
    prompt: promptText.optional(),
    expected: expectedText.nullable().optional(),
    position: position.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Change at least one field.");
const runTargetSchema = {
  scenario_ids: z.array(uuid).min(1).max(AGENT_SCENARIOS_MAX).optional(),
  compare_version: z.number().int().positive().optional(),
};
export const scenarioEstimateSchema = z.strictObject(runTargetSchema);
export const scenarioRunSchema = z.strictObject({
  ...runTargetSchema,
  /** The estimate the member saw and confirmed (AB-20): Run refuses without it. */
  estimated: z.strictObject({
    revision: z.number().int().positive(),
    executions: z.number().int().positive(),
  }),
});
export const scenarioFromThreadSchema = z.strictObject({
  thread_id: uuid,
  entry_id: z.string().min(1).max(256).optional(),
});

const notFound = (c: Context) =>
  c.json({ code: "agent_not_found", message: "No such agent." }, 404);
const forbidden = (c: Context) =>
  c.json({ code: "forbidden", message: "Only people who may edit this agent can do that." }, 403);
const refusal = (c: Context, r: ScenarioRefusal) =>
  c.json({ code: r.code, message: r.message }, r.status);

/** Why a scenario change was refused, as a response. */
function changeRefused(c: Context, error: ScenarioChangeError) {
  if (error === "scenario_limit")
    return c.json(
      {
        code: "scenario_limit",
        message: `An agent has at most ${AGENT_SCENARIOS_MAX} scenarios. Remove one first.`,
      },
      409,
    );
  if (error === "agent_turn")
    return c.json(
      {
        code: "agent_turn",
        message: "Kaiju is changing this agent right now. Try again when its turn ends.",
      },
      409,
    );
  if (error === "archived")
    return c.json(
      { code: "agent_archived", message: "This agent is archived. Unarchive it to change it." },
      409,
    );
  if (error === "scenario_not_found") return scenarioNotFound(c);
  return notFound(c);
}

export function mountScenarioRoutes(
  app: Hono<{ Variables: TeamVariables }>,
  deps: ScenarioRouteDeps,
): void {
  const { db } = deps;

  /** The agent if the caller may edit it; else the response to send. */
  async function editable(c: Context) {
    const found = await deps.resolve(c);
    if (!found) return { response: notFound(c) } as const;
    if (!found.access.edit) return { response: forbidden(c) } as const;
    return { found } as const;
  }

  app.get("/:id/scenarios", async (c) => {
    const found = await deps.resolve(c);
    if (!found) return notFound(c);
    if (!found.access.readDefinition) return forbidden(c);
    const rows = await inLocation(db, found.location, (tx) =>
      listScenarios(tx, found.location, found.agent.id),
    );
    return c.json({
      scenarios: rows.map(scenarioView),
      max: AGENT_SCENARIOS_MAX,
      canEdit: found.access.edit,
    });
  });

  app.post("/:id/scenarios", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const body = await parseBody(c, scenarioCreateSchema);
    if (!body) return invalidRequest(c, "Give a title and a prompt (and optionally expected).");
    const { agent, location } = e.found;
    const userId = deps.userId(c);
    const result = await reviseScenarios(db, location, agent.id, userId, async (tx) => {
      const created = await createScenario(tx, location, agent.id, body, userId);
      if (!created.ok) return created;
      return {
        ok: true,
        change: {
          value: created.value,
          summary: `Added scenario ${quoted(created.value.title)}`,
          change: "created",
          ids: [created.value.id],
        },
      };
    });
    if (!result.ok) return changeRefused(c, result.error);
    return c.json({ scenario: scenarioView(result.value), revision: result.agent.revision }, 201);
  });

  app.put("/:id/scenarios/:sid", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const sid = uuid.safeParse(c.req.param("sid"));
    const body = await parseBody(c, scenarioUpdateSchema);
    if (!body) return invalidRequest(c, "Send title, prompt, expected or position.");
    if (!sid.success) return scenarioNotFound(c);
    const { agent, location } = e.found;
    const userId = deps.userId(c);
    const result = await reviseScenarios(db, location, agent.id, userId, async (tx) => {
      const updated = await updateScenario(tx, location, agent.id, sid.data, body, userId);
      if (!updated.ok) return updated;
      return {
        ok: true,
        change: {
          value: updated.value,
          summary: `Changed scenario ${quoted(updated.value.title)}`,
          change: "updated",
          ids: [sid.data],
        },
      };
    });
    if (!result.ok) return changeRefused(c, result.error);
    return c.json({ scenario: scenarioView(result.value), revision: result.agent.revision });
  });

  app.delete("/:id/scenarios/:sid", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const sid = uuid.safeParse(c.req.param("sid"));
    if (!sid.success) return scenarioNotFound(c);
    const { agent, location } = e.found;
    const userId = deps.userId(c);
    const result = await reviseScenarios(db, location, agent.id, userId, async (tx) => {
      const [gone] = await scenariosById(tx, location, agent.id, [sid.data]);
      if (!gone || !(await deleteScenario(tx, location, agent.id, sid.data)))
        return { ok: false, error: "scenario_not_found" };
      return {
        ok: true,
        change: {
          value: null,
          summary: `Removed scenario ${quoted(gone.title)}`,
          change: "deleted",
          ids: [sid.data],
        },
      };
    });
    if (!result.ok) return changeRefused(c, result.error);
    return c.body(null, 204);
  });

  app.post("/:id/scenarios/from-thread", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const body = await parseBody(c, scenarioFromThreadSchema);
    if (!body)
      return invalidRequest(c, "Give the test chat's thread_id (and optionally entry_id).");
    const proposal = await proposalFromThread(
      db,
      deps.teamId(c),
      deps.userId(c),
      e.found.agent.id,
      body.thread_id,
      body.entry_id,
    );
    if (!proposal)
      return c.json(
        {
          code: "message_not_found",
          message: "Save as scenario works on your own messages in this agent's test chat.",
        },
        404,
      );
    return c.json({ scenario: proposal });
  });

  app.post("/:id/scenarios/estimate", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const body = await parseBody(c, scenarioEstimateSchema);
    if (!body) return invalidRequest(c, "Send scenario_ids and compare_version, both optional.");
    const result = await estimateScenarioRun(db, who(c), e.found.agent, e.found.location, {
      scenarioIds: body.scenario_ids,
      compareVersion: body.compare_version,
    });
    if (!result.ok) return refusal(c, result.refusal);
    return c.json(result.value);
  });

  app.post("/:id/scenarios/runs", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const raw = await c.req.json().catch(() => null);
    if (raw && typeof raw === "object" && !("estimated" in raw))
      return c.json(
        {
          code: "estimate_required",
          message: "Get an estimate first (POST …/scenarios/estimate) and confirm it.",
        },
        400,
      );
    const body = scenarioRunSchema.safeParse(raw);
    if (!body.success) return invalidRequest(c, "Send the confirmed estimate with the run.");
    const result = await startScenarioRun(db, who(c), e.found.agent, e.found.location, {
      scenarioIds: body.data.scenario_ids,
      compareVersion: body.data.compare_version,
      estimated: body.data.estimated,
    });
    if (!result.ok) return refusal(c, result.refusal);
    return c.json(result.value, 202);
  });

  app.get("/:id/scenarios/runs", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const runs = await withTeam(db, deps.teamId(c), (tx) =>
      tx.execute<RunRow>(sql`
        SELECT ${RUN_COLUMNS} FROM agent_scenario_runs
         WHERE team_id = ${deps.teamId(c)} AND agent_scope = ${e.found.agent.scope}
           AND agent_id = ${e.found.agent.id}
         ORDER BY started_at DESC, id DESC LIMIT 50`),
    );
    return c.json({ runs: runs.rows.map(runView) });
  });

  app.get("/:id/scenarios/runs/:runId", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const runId = uuid.safeParse(c.req.param("runId"));
    if (!runId.success) return runNotFound(c);
    const teamId = deps.teamId(c);
    const out = await withTeam(db, teamId, async (tx) => {
      const run = await tx.execute<RunRow>(sql`
        SELECT ${RUN_COLUMNS} FROM agent_scenario_runs
         WHERE team_id = ${teamId} AND id = ${runId.data} AND agent_scope = ${e.found.agent.scope}
           AND agent_id = ${e.found.agent.id}`);
      if (!run.rows[0]) return null;
      const results = await tx.execute<ResultRow>(sql`
        SELECT scenario_id, side, state, thread_id, tested, outcome, reply, tool_calls, verdict,
               verdict_reason, tokens_in, tokens_out, cost_usd, judge_cost_usd, started_at,
               finished_at
          FROM agent_scenario_results
         WHERE team_id = ${teamId} AND scenario_run_id = ${runId.data}
         ORDER BY scenario_id, side`);
      return { run: run.rows[0], results: results.rows };
    });
    if (!out) return runNotFound(c);
    // The draft is never frozen during a run: each result records the revision it ran on, and
    // the run says when the draft (definition or scenarios) changed since it started.
    const current = e.found.agent.revision;
    return c.json({
      run: runView(out.run),
      results: out.results.map(resultView),
      draft: {
        currentRevision: current,
        changedSince: out.run.draft_revision !== null && out.run.draft_revision !== current,
      },
    });
  });

  app.post("/:id/scenarios/runs/:runId/cancel", async (c) => {
    const e = await editable(c);
    if ("response" in e) return e.response;
    const runId = uuid.safeParse(c.req.param("runId"));
    if (!runId.success) return runNotFound(c);
    const teamId = deps.teamId(c);
    const userId = deps.userId(c);
    const cancelled = await withTeam(db, teamId, async (tx) => {
      const own = await tx.execute(sql`
        SELECT 1 FROM agent_scenario_runs
         WHERE team_id = ${teamId} AND id = ${runId.data} AND requested_by = ${userId}
           AND agent_id = ${e.found.agent.id}`);
      if (own.rows.length === 0) return null;
      return closeScenarioRun(tx, teamId, runId.data, "cancelled", null, {
        kind: "user",
        id: userId,
      });
    });
    if (cancelled === null) return runNotFound(c);
    if (!cancelled)
      return c.json({ code: "run_finished", message: "This run has already finished." }, 409);
    return c.json({ cancelled: true });
  });

  function who(c: Context) {
    return { teamId: deps.teamId(c), userId: deps.userId(c), role: deps.role(c) };
  }
}

const scenarioNotFound = (c: Context) =>
  c.json({ code: "scenario_not_found", message: "No such scenario." }, 404);
const runNotFound = (c: Context) =>
  c.json({ code: "scenario_run_not_found", message: "No such scenario run." }, 404);

const RUN_COLUMNS = sql.raw(`id, agent_scope, agent_id, requested_by, draft_revision,
  compare_version, status, scenarios, estimate, models, judge_model, progress_total, progress_done,
  totals, failure, started_at, finished_at`);

interface RunRow extends Record<string, unknown> {
  id: string;
  requested_by: string;
  draft_revision: number | null;
  compare_version: number | null;
  status: string;
  scenarios: unknown;
  estimate: unknown;
  models: unknown;
  judge_model: unknown;
  progress_total: number;
  progress_done: number;
  totals: unknown;
  failure: unknown;
  started_at: Date | string;
  finished_at: Date | string | null;
}

interface ResultRow extends Record<string, unknown> {
  scenario_id: string;
  side: string;
  state: string;
  thread_id: string | null;
  tested: number | null;
  outcome: string | null;
  reply: string | null;
  tool_calls: unknown;
  verdict: string | null;
  verdict_reason: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: string | number | null;
  judge_cost_usd: string | number | null;
  started_at: Date | string | null;
  finished_at: Date | string | null;
}

const iso = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());
const usd = (v: string | number | null) => (v === null ? null : Number(v));

function runView(r: RunRow) {
  return {
    id: r.id,
    requestedBy: r.requested_by,
    draftRevision: r.draft_revision,
    compareVersion: r.compare_version,
    status: r.status,
    scenarios: r.scenarios,
    estimate: r.estimate,
    models: r.models,
    judgeModel: r.judge_model,
    progress: { done: r.progress_done, total: r.progress_total },
    totals: r.totals,
    failure: r.failure,
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
  };
}

function resultView(r: ResultRow) {
  return {
    scenarioId: r.scenario_id,
    side: r.side,
    state: r.state,
    threadId: r.thread_id,
    /** The draft revision (side draft) or version (side version) the run really started on. */
    tested: r.tested,
    outcome: r.outcome,
    reply: r.reply,
    toolCalls: r.tool_calls ?? [],
    verdict: r.verdict,
    verdictReason: r.verdict_reason,
    tokensIn: r.tokens_in,
    tokensOut: r.tokens_out,
    costUsd: usd(r.cost_usd),
    judgeCostUsd: usd(r.judge_cost_usd),
    startedAt: iso(r.started_at),
    finishedAt: iso(r.finished_at),
  };
}

/**
 * Save as scenario (spec 5.7): the member's own message in their test chat of this agent becomes
 * the proposed prompt (the latest one, or `entryId`); the title is its first line. Nothing from
 * replies, tool results or files is copied, and nothing is saved: the member edits and saves it.
 */
export async function proposalFromThread(
  db: KaijuDb,
  teamId: string,
  userId: string,
  agentId: string,
  threadId: string,
  entryId: string | undefined,
): Promise<{ title: string; prompt: string; expected: null } | null> {
  return withTeam(db, teamId, async (tx) => {
    const thread = await tx.execute(sql`
      SELECT 1 FROM threads
       WHERE team_id = ${teamId} AND id = ${threadId} AND owner_user_id = ${userId}
         AND is_test AND NOT skill_eval AND agent_id = ${agentId} AND deleted_at IS NULL`);
    if (thread.rows.length === 0) return null;
    const entry = await tx.execute<{ content: unknown }>(sql`
      SELECT payload -> 'message' -> 'content' AS content FROM thread_entries
       WHERE team_id = ${teamId} AND thread_id = ${threadId} AND type = 'message'
         AND payload -> 'message' ->> 'role' = 'user'
         ${entryId === undefined ? sql`` : sql`AND entry_id = ${entryId}`}
       ORDER BY seq DESC LIMIT 1`);
    const row = entry.rows[0];
    if (!row) return null;
    const text = splitAppContext(messageText(row.content)).rest.trim();
    if (text === "") return null;
    const prompt = text.slice(0, AGENT_SCENARIO_PROMPT_MAX);
    const firstLine = prompt.split("\n")[0]?.trim() ?? "";
    const proposed = {
      title: (firstLine === "" ? "Saved exchange" : firstLine).slice(0, 80),
      prompt,
    };
    // Valid as the agent file would carry it (no control characters).
    if (!agentScenarioSchema.safeParse(proposed).success) return null;
    return { ...proposed, expected: null };
  });
}
