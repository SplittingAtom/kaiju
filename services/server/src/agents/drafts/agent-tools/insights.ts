import { sql, withTeam } from "@kaiju/db";
import {
  AGENT_NOT_FOUND,
  editableAgent,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
} from "./authorize.js";

/** How far back the draft's tests are read (spec 5.6: 30 days). */
const USAGE_DAYS = 30;

/**
 * `read_agent_draft_usage` (KOBE-1034, spec 5.6, 5.11 "Tighten tools from tests"): the tool names
 * the draft's builder test chats in this Workspace called in the last 30 days, with counts and
 * policy outcomes (called, refused, asked). Never inputs or outputs. Scenario runs join once they
 * exist (AGB-3: their threads are eval threads of the agent).
 */
export async function usageForAgent(
  ctx: AgentToolContext,
  agentId: string,
): Promise<AgentToolOutcome> {
  const found = await editableAgent(ctx, agentId);
  if (!found) return refused("not_found", AGENT_NOT_FOUND);
  const rows = await withTeam(ctx.db, ctx.teamId, (tx) =>
    tx.execute<{ tool: string; type: string; n: number }>(sql`
      SELECT e.payload ->> 'tool' AS tool, e.type, count(*)::int AS n
        FROM run_events e
        JOIN runs r ON r.team_id = e.team_id AND r.id = e.run_id
        JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE e.team_id = ${ctx.teamId} AND t.agent_id = ${found.agent.id}
         AND (t.is_test OR t.skill_eval)
         AND e.type IN ('tool.call', 'policy.denied', 'approval.requested')
         AND e.created_at > now() - make_interval(days => ${USAGE_DAYS})
       GROUP BY 1, 2`),
  );
  const tools = new Map<string, { called: number; refused: number; asked: number }>();
  for (const r of rows.rows) {
    if (!r.tool) continue;
    const t = tools.get(r.tool) ?? { called: 0, refused: 0, asked: 0 };
    if (r.type === "tool.call") t.called += r.n;
    else if (r.type === "policy.denied") t.refused += r.n;
    else t.asked += r.n;
    tools.set(r.tool, t);
  }
  return {
    ok: true,
    result: {
      agent_id: found.agent.id,
      days: USAGE_DAYS,
      tools: [...tools.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, 200)
        .map(([tool, counts]) => ({ tool, ...counts })),
      note: "Tool names and counts from the draft's tests only. Narrowing Allowed tools to these applies at once; adding a tool outside the current lists waits for the member's Confirm.",
    },
  };
}

/**
 * `compare_agent_models` (KOBE-1034, spec 5.6, 5.11): the models the member may use in this
 * Workspace with their prices (KOBE-977; unpriced marked), and the draft's measured tokens per
 * turn from its tests, as a cost per typical turn. Changing the model is the agent's `model` edit.
 */
export async function compareModelsForAgent(
  ctx: AgentToolContext,
  agentId: string,
): Promise<AgentToolOutcome> {
  const found = await editableAgent(ctx, agentId);
  if (!found) return refused("not_found", AGENT_NOT_FOUND);
  const { models, measured } = await withTeam(ctx.db, ctx.teamId, async (tx) => {
    const models = await tx.execute<{
      alias: string;
      is_default: boolean;
      input: string | null;
      output: string | null;
    }>(sql`
      SELECT c.alias, t.is_default, c.input_usd_per_mtok AS input, c.output_usd_per_mtok AS output
        FROM model_catalog c JOIN team_models t ON t.team_id = ${ctx.teamId} AND t.alias = c.alias
       ORDER BY c.alias`);
    const measured = await tx.execute<{
      turns: number;
      input: number | null;
      output: number | null;
    }>(sql`
      SELECT count(DISTINCT u.run_id)::int AS turns,
             avg(u.input_tokens + u.cache_read_tokens + u.cache_write_tokens)::float8 AS input,
             avg(u.output_tokens)::float8 AS output
        FROM run_usage u JOIN threads t ON t.team_id = u.team_id AND t.id = u.thread_id
       WHERE u.team_id = ${ctx.teamId} AND u.kind = 'run' AND t.agent_id = ${found.agent.id}
         AND t.is_test AND u.at > now() - interval '30 days'`);
    return { models: models.rows, measured: measured.rows[0] };
  });
  const turns = measured?.turns ?? 0;
  const perCall = {
    input: Math.round(measured?.input ?? 0),
    output: Math.round(measured?.output ?? 0),
  };
  return {
    ok: true,
    result: {
      agent_id: found.agent.id,
      current_model: found.agent.frontmatter.model ?? null,
      measured_from_test_turns: turns,
      tokens_per_model_call: turns > 0 ? perCall : null,
      models: models.map((m) => {
        const priced = m.input !== null && m.output !== null;
        return {
          alias: m.alias,
          default: m.is_default,
          ...(priced
            ? {
                usd_per_mtok: { input: Number(m.input), output: Number(m.output) },
                ...(turns > 0
                  ? {
                      usd_per_model_call:
                        Math.round(
                          ((perCall.input * Number(m.input) + perCall.output * Number(m.output)) /
                            1_000_000) *
                            1_000_000,
                        ) / 1_000_000,
                    }
                  : {}),
              }
            : { unpriced: true }),
        };
      }),
      note:
        turns > 0
          ? "Cost per model call from the draft's test chats (cache tokens priced as input). Recommend a model; set it with edit_agent_draft only after the member agrees."
          : "No test turns yet: run test_agent_draft first for a measured cost per turn.",
    },
  };
}
