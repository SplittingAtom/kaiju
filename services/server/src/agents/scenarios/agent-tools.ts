import {
  editAgentScenariosInputSchema,
  runAgentScenariosInputSchema,
  type AgentScenarioChange,
} from "@kaiju/protocol";
import { AGENT_SCENARIOS_MAX, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { hitRateLimit } from "../../rate-limit.js";
import type { ScenarioTools } from "../drafts/agent-tools/index.js";
import {
  AGENT_NOT_FOUND,
  editableAgent,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
} from "../drafts/agent-tools/authorize.js";
import { markTold } from "../drafts/agent-tools/changes.js";
import { AGENT_EDIT_RATE } from "../drafts/agent-tools/edit.js";
import { draftSummary } from "../drafts/agent-tools/summary.js";
import { inLocation, type AgentLocation } from "../store.js";
import {
  quoted,
  reviseScenariosAsAgent,
  type AgentScenarioChangeError,
  type ScenarioChangeKind,
} from "./revise.js";
import { estimateScenarioRun } from "./start.js";
import {
  createScenario,
  deleteScenario,
  listScenarios,
  scenariosById,
  updateScenario,
  type ScenarioWriteError,
} from "./store.js";

/**
 * The agent's side of scenarios (KOBE-1039, KOBE-1040, spec agent-builder 5.6, 5.7, AB-13, AB-20,
 * AB-21): `edit_agent_scenarios` creates, replaces and deletes the agent's scenarios at the
 * revision the agent read, all or nothing, as part of its turn's one revision (diff and Undo in
 * History; scenarios widen nothing, so no confirm). `run_agent_scenarios` answers the estimate
 * only; the conversation shows it as a card with **Run** and nothing is spent until the member
 * clicks it. `read_agent_draft` with `scenarios` lists them.
 */
export function createScenarioAgentTools(db: KaijuDb): ScenarioTools {
  return {
    async edit(ctx: AgentToolContext, raw: unknown): Promise<AgentToolOutcome> {
      const input = editAgentScenariosInputSchema.safeParse(raw);
      if (!input.success)
        return refused(
          "invalid_input",
          "Give agent_id, rev and changes (create: title, prompt, expected?; replace: scenario_id and what changes; delete: scenario_id).",
        );
      const { agent_id: agentId, rev, changes } = input.data;
      const empty = changes.find(
        (c) =>
          c.op === "replace" &&
          c.title === undefined &&
          c.prompt === undefined &&
          c.expected === undefined,
      );
      if (empty)
        return refused("invalid_input", "A replace needs a title, prompt or expected to change.");
      if (!(await hitRateLimit(ctx.db, `agent-draft-agent-edit:${ctx.userId}`, AGENT_EDIT_RATE)))
        return refused("rate_limited", "Too many draft edits; wait a few minutes.");
      const found = await editableAgent(ctx, agentId);
      if (!found) return refused("not_found", AGENT_NOT_FOUND);
      const { location } = found;
      const out = await reviseScenariosAsAgent(
        db,
        location,
        agentId,
        ctx.userId,
        { runId: ctx.runId, runTeamId: ctx.teamId, expectedRevision: rev },
        (tx) => applyChanges(tx, location, agentId, ctx.userId, changes, input.data.summary),
      );
      if (!out.ok) {
        if (out.error === "stale_revision" && out.agent) {
          await markTold(ctx, out.agent.id, out.agent.revision);
          return {
            ok: true,
            result: {
              applied: false,
              status: "stale_revision",
              note: "Someone changed this draft since you read it. Nothing was changed: read its scenarios again (read_agent_draft with scenarios) and make your change on the current rev.",
              draft: draftSummary(out.agent, location.scope),
            },
          };
        }
        return changeRefused(out.error);
      }
      await markTold(ctx, out.agent.id, out.agent.revision);
      const scenarios = await inLocation(db, location, (tx) =>
        listScenarios(tx, location, agentId),
      );
      return {
        ok: true,
        result: {
          applied: true,
          agent_id: agentId,
          rev: out.agent.revision,
          changed: out.value,
          scenarios: scenarios.map(scenarioOut),
          note: "Saved in your turn's revision: the member sees the scenarios in the builder's Test section and can Undo the change in History. Nothing has run; run_agent_scenarios gives the member an estimate with Run.",
        },
      };
    },

    async estimate(ctx: AgentToolContext, raw: unknown): Promise<AgentToolOutcome> {
      const input = runAgentScenariosInputSchema.safeParse(raw);
      if (!input.success)
        return refused("invalid_input", "Give agent_id (and optionally scenario_ids, compare).");
      const found = await editableAgent(ctx, input.data.agent_id);
      if (!found) return refused("not_found", AGENT_NOT_FOUND);
      const { agent, location } = found;
      const compare = input.data.compare === true ? (agent.currentVersion ?? undefined) : undefined;
      if (input.data.compare === true && compare === undefined)
        return refused("not_published", "The agent has no published version to compare with yet.");
      const out = await estimateScenarioRun(
        db,
        { teamId: ctx.teamId, userId: ctx.userId, role: ctx.role },
        agent,
        location,
        { scenarioIds: input.data.scenario_ids, compareVersion: compare },
      );
      if (!out.ok) return refused(out.refusal.code, out.refusal.message);
      const { estimate, revision, compareVersion, blocked } = out.value;
      return {
        ok: true,
        result: {
          agent_id: agent.id,
          rev: revision,
          compare_version: compareVersion,
          estimate: {
            executions: estimate.executions,
            cost_usd: estimate.costUsd,
            minutes: estimate.minutes,
            basis: estimate.basis,
          },
          blocked,
          note: "Nothing has run. The member sees this estimate as a card with Run in the conversation; the run starts only when they click it, and its results show in the builder's Test section.",
        },
      };
    },

    async list(ctx: AgentToolContext, agentId: string): Promise<unknown> {
      const found = await editableAgent(ctx, agentId);
      if (!found) return [];
      const rows = await inLocation(db, found.location, (tx) =>
        listScenarios(tx, found.location, agentId),
      );
      return rows.map(scenarioOut);
    },
  };
}

const scenarioOut = (s: {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly expected: string | null;
}) => ({ scenario_id: s.id, title: s.title, prompt: s.prompt, expected: s.expected });

/** An expected behaviour as stored: empty clears it. */
const expectedOf = (text: string | undefined): string | null | undefined =>
  text === undefined ? undefined : text.trim() === "" ? null : text;

type Applied = { created: string[]; replaced: string[]; deleted: string[] };

/** One revision's worth of the agent's changes, in order; any refusal rolls them all back. */
async function applyChanges(
  tx: KaijuTx,
  location: AgentLocation,
  agentId: string,
  userId: string,
  changes: readonly AgentScenarioChange[],
  summary: string | undefined,
): Promise<
  | {
      ok: true;
      change: { value: Applied; summary: string } & ScenarioChangeKind & {
          changes: ScenarioChangeKind[];
        };
    }
  | { ok: false; error: ScenarioWriteError }
> {
  const done: Applied = { created: [], replaced: [], deleted: [] };
  const lines: string[] = [];
  for (const c of changes) {
    if (c.op === "create") {
      const made = await createScenario(
        tx,
        location,
        agentId,
        { title: c.title, prompt: c.prompt, expected: expectedOf(c.expected) ?? undefined },
        userId,
      );
      if (!made.ok) return made;
      done.created.push(made.value.id);
      lines.push(`Added scenario ${quoted(made.value.title)}`);
    } else if (c.op === "replace") {
      const updated = await updateScenario(
        tx,
        location,
        agentId,
        c.scenario_id,
        { title: c.title, prompt: c.prompt, expected: expectedOf(c.expected) },
        userId,
      );
      if (!updated.ok) return updated;
      done.replaced.push(c.scenario_id);
      lines.push(`Changed scenario ${quoted(updated.value.title)}`);
    } else {
      const [gone] = await scenariosById(tx, location, agentId, [c.scenario_id]);
      if (!gone || !(await deleteScenario(tx, location, agentId, c.scenario_id)))
        return { ok: false, error: "scenario_not_found" };
      done.deleted.push(c.scenario_id);
      lines.push(`Removed scenario ${quoted(gone.title)}`);
    }
  }
  const created: ScenarioChangeKind = { change: "created", ids: done.created };
  const kinds: ScenarioChangeKind[] = [
    created,
    { change: "updated", ids: done.replaced },
    { change: "deleted", ids: done.deleted },
  ];
  const first = kinds.find((k) => k.ids.length > 0) ?? created;
  return {
    ok: true,
    change: {
      value: done,
      summary: summary?.trim() || scenarioSummary(done, lines),
      change: first.change,
      ids: first.ids,
      changes: kinds,
    },
  };
}

/** The revision's line: the one change, or counts of each kind. */
function scenarioSummary(done: Applied, lines: readonly string[]): string {
  const [only] = lines;
  if (lines.length === 1 && only !== undefined) return only;
  const parts = [
    done.created.length > 0 ? `added ${done.created.length}` : "",
    done.replaced.length > 0 ? `changed ${done.replaced.length}` : "",
    done.deleted.length > 0 ? `removed ${done.deleted.length}` : "",
  ].filter(Boolean);
  const text = parts.join(", ");
  return `Scenarios: ${text}`;
}

const CHANGE_REFUSALS: Record<
  Exclude<AgentScenarioChangeError, "stale_revision">,
  [string, string]
> = {
  scenario_limit: [
    "scenario_limit",
    `An agent has at most ${AGENT_SCENARIOS_MAX} scenarios. Remove some first (op delete) or change existing ones (op replace).`,
  ],
  scenario_not_found: [
    "scenario_not_found",
    "No such scenario on this agent: read its scenarios with read_agent_draft (include scenarios). Nothing was changed.",
  ],
  agent_turn: [
    "agent_turn",
    "Another conversation's agent is changing this draft. Try again when its turn ends.",
  ],
  archived: ["archived", "This agent is archived. Only the member can unarchive it."],
  not_found: ["not_found", AGENT_NOT_FOUND],
};

function changeRefused(error: AgentScenarioChangeError): AgentToolOutcome {
  const [code, message] = CHANGE_REFUSALS[error === "stale_revision" ? "not_found" : error];
  return refused(code, message);
}
