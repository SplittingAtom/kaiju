import { randomUUID } from "node:crypto";
import type { DryRunAgentDraftInput, PolicyEngine, ToolRegistry } from "@kaiju/protocol";
import type { AgentDraftToolFrame } from "@kaiju/protocol/sandbox-wire";
import type { KaijuDb, TeamRole } from "@kaiju/db";
import { runWithAuditContext } from "../../../audit/context.js";
import { logger } from "../../../logger.js";
import type { ServerCallClient } from "../../../models/gateway-client.js";
import {
  AGENT_NOT_FOUND,
  agentToolContext,
  editableAgent,
  refused,
  type AgentToolContext,
  type AgentToolOutcome,
  type AgentToolTarget,
} from "./authorize.js";
import { dryRunForAgent } from "./dry-run.js";
import { editForAgent } from "./edit.js";
import { compareModelsForAgent, usageForAgent } from "./insights.js";
import { readForAgent } from "./read.js";
import { recordAgentDraftSaved, savedPayload } from "./saved-event.js";
import { WIRE_DEFAULTS } from "../../../sandbox-wire/constants.js";
import { testForAgent, type AgentTestDeps } from "./test-prompt.js";

export type { AgentToolOutcome, AgentToolTarget } from "./authorize.js";

/**
 * The agent draft tools on the server (KOBE-1034; contract: packages/protocol
 * `agent-draft-agent-tools.ts`). The connection hands a call over once the gate checked the
 * capability, the lease and the allowed call (sandbox-wire/agent-draft-tool.ts); from here every
 * call is re-checked against server state (`authorize.ts`, the one place these tools are
 * authorized) and acts as the run's member, on agents that member may edit, through the drafts
 * service (AGB-1): widenings only as pending changes, never Dangerous mode, never publish, assign,
 * propose, confirm or dismiss.
 *
 * Scenarios (`edit_agent_scenarios`, `run_agent_scenarios`; `agents/scenarios/agent-tools.ts`,
 * KOBE-1039, KOBE-1040) and Orbit (`run_agent_orbit`) are bound through
 * {@link AgentDraftAgentTools.use}; where they are not, they answer `unavailable`. `run_agent_*`
 * only ever estimates: the member clicks Run.
 */
export interface ScenarioTools {
  edit(ctx: AgentToolContext, input: unknown): Promise<AgentToolOutcome>;
  estimate(ctx: AgentToolContext, input: unknown): Promise<AgentToolOutcome>;
  list(ctx: AgentToolContext, agentId: string): Promise<unknown>;
}
export interface OrbitTools {
  estimate(ctx: AgentToolContext, agentId: string): Promise<AgentToolOutcome>;
}

export interface AgentDraftAgentTools {
  /** Binds what is built after the wire (the run orchestrator, scenarios, Orbit). */
  use(late: {
    readonly submit?: AgentTestDeps["submit"];
    readonly testWaitMs?: number;
    readonly testPollMs?: number;
    readonly scenarios?: ScenarioTools;
    readonly orbit?: OrbitTools;
  }): void;
  handle(
    target: { readonly teamId: string; readonly userId: string },
    frame: AgentDraftToolFrame,
  ): Promise<AgentToolOutcome>;
  /**
   * The member's own dry run from the builder's Test section (KOBE-1039, spec 5.8): the same
   * dry run as `dry_run_agent_draft`, for the signed-in member on an agent they may edit; the
   * policy engine sees a run id made up for the occasion (nothing runs, nothing is stored but
   * the audit line).
   */
  memberDryRun(
    member: { readonly teamId: string; readonly userId: string; readonly role: TeamRole },
    input: DryRunAgentDraftInput,
  ): Promise<AgentToolOutcome>;
}

export interface AgentDraftAgentToolOptions {
  readonly engine: PolicyEngine;
  readonly registry: ToolRegistry;
  /** The gateway client for the dry run (absent: dry runs answer `unavailable`). */
  readonly serverCalls?: ServerCallClient | undefined;
  /** The run's event cap (`agent.draft_saved` stays clear of it). */
  readonly runMaxEvents?: number;
}

const unavailable = (what: string) =>
  refused("unavailable", `${what} are not available on this server yet.`);

export function createAgentDraftAgentTools(
  db: KaijuDb,
  options: AgentDraftAgentToolOptions,
): AgentDraftAgentTools {
  let submit: AgentTestDeps["submit"] | undefined;
  let waits: { waitMs?: number; pollMs?: number } = {};
  let scenarios: ScenarioTools | undefined;
  let orbit: OrbitTools | undefined;
  const runMaxEvents = options.runMaxEvents ?? WIRE_DEFAULTS.runMaxEvents;
  const dryRunDeps = {
    client: options.serverCalls,
    engine: options.engine,
    registry: options.registry,
    log: logger,
  };

  async function dispatch(ctx: AgentToolContext, frame: AgentDraftToolFrame) {
    switch (frame.tool) {
      case "read_agent_draft": {
        const s = scenarios;
        return readForAgent(ctx, frame.input, s ? (agent) => s.list(ctx, agent.id) : undefined);
      }
      case "edit_agent_draft": {
        const out = await editForAgent(ctx, frame.input);
        // KOBE-1035: the server's record of the save or proposal, for the web's card and tab.
        const saved = savedPayload(frame.tool_call_id, frame.input, out);
        if (saved) await recordAgentDraftSaved(db, runMaxEvents, ctx, saved);
        return out;
      }
      case "edit_agent_scenarios":
        if (!(await editableAgent(ctx, frame.input.agent_id)))
          return refused("not_found", AGENT_NOT_FOUND);
        return scenarios ? scenarios.edit(ctx, frame.input) : unavailable("Scenarios");
      case "test_agent_draft":
        if (!submit) return refused("unavailable", "Tests are not available here.");
        return testForAgent({ submit, ...waits }, ctx, frame.input);
      case "dry_run_agent_draft":
        return dryRunForAgent(dryRunDeps, ctx, frame.input);
      case "run_agent_scenarios":
        if (!(await editableAgent(ctx, frame.input.agent_id)))
          return refused("not_found", AGENT_NOT_FOUND);
        return scenarios ? scenarios.estimate(ctx, frame.input) : unavailable("Scenario runs");
      case "run_agent_orbit":
        if (!(await editableAgent(ctx, frame.input.agent_id)))
          return refused("not_found", AGENT_NOT_FOUND);
        return orbit ? orbit.estimate(ctx, frame.input.agent_id) : unavailable("Orbit evaluations");
      case "read_agent_draft_usage":
        return usageForAgent(ctx, frame.input.agent_id);
      case "compare_agent_models":
        return compareModelsForAgent(ctx, frame.input.agent_id);
    }
  }

  return {
    use(late) {
      if (late.submit) submit = late.submit;
      if (late.testWaitMs !== undefined) waits = { ...waits, waitMs: late.testWaitMs };
      if (late.testPollMs !== undefined) waits = { ...waits, pollMs: late.testPollMs };
      if (late.scenarios) scenarios = late.scenarios;
      if (late.orbit) orbit = late.orbit;
    },
    async handle(target, frame) {
      const t: AgentToolTarget = {
        teamId: target.teamId,
        userId: target.userId,
        threadId: frame.thread_id,
        runId: frame.run_id,
        toolCallId: frame.tool_call_id,
      };
      const checked = await agentToolContext(db, t);
      if (!checked.ok) return checked;
      // Every audit event the call causes names the member (who acted through their agent).
      return runWithAuditContext(
        { actor: { kind: "user", id: target.userId }, ip: null, userAgent: null },
        () => dispatch(checked.ctx, frame),
      );
    },
    memberDryRun(member, input) {
      const ctx: AgentToolContext = {
        ...member,
        db,
        threadId: randomUUID(),
        runId: randomUUID(),
        toolCallId: "builder-dry-run",
      };
      return dryRunForAgent(dryRunDeps, ctx, input, "member");
    },
  };
}

/** A failure inside a tool as its answer (details in the server log only). */
export function failedOutcome(err: unknown, frame: AgentDraftToolFrame): AgentToolOutcome {
  logger.error({ err, run_id: frame.run_id, tool: frame.tool }, "agent draft tool failed");
  return { ok: false, code: "storage_failed", message: "The agent draft tool failed. Try again." };
}
