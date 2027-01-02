import type { SkillDraftToolFrame } from "@kaiju/protocol/sandbox-wire";
import type { KaijuDb } from "@kaiju/db";
import { logger } from "../../../logger.js";
import type { BlobStore } from "../../../retention/blobs.js";
import { WIRE_DEFAULTS } from "../../../sandbox-wire/constants.js";
import { recordSaved } from "../tool.js";
import { editForAgent } from "./edit.js";
import { estimateForAgent, suggestForAgent } from "./evals.js";
import { readForAgent } from "./read.js";
import { agentDraftContext, type AgentToolOutcome, type AgentToolTarget } from "./run-context.js";
import { testForAgent, type TestPromptDeps } from "./test-prompt.js";

export type { AgentToolOutcome, AgentToolTarget } from "./run-context.js";

/**
 * The agent skill draft tools on the server (KOBE-962; contract: packages/protocol
 * `skill-draft-agent-tools.ts`). The connection hands a call over once the gate checked the
 * capability, the lease and the allowed call (sandbox-wire/skill-draft-tool.ts); from here every
 * call is re-checked against server state (agent-tools/run-context.ts) and acts as the run's
 * member, on drafts that member may edit.
 */
export interface SkillDraftAgentTools {
  /**
   * Binds what is built after the wire (the run orchestrator for test prompts); tests also
   * shorten the test prompt's wait here.
   */
  use(late: {
    readonly submit?: TestPromptDeps["submit"];
    readonly testWaitMs?: number;
    readonly testPollMs?: number;
  }): void;
  handle(
    target: { readonly teamId: string; readonly userId: string },
    frame: SkillDraftToolFrame,
  ): Promise<AgentToolOutcome>;
}

export interface SkillDraftAgentToolOptions {
  readonly blobs?: BlobStore | undefined;
  readonly runMaxEvents?: number;
  /** Test prompt wait (tests shorten it). */
  readonly testWaitMs?: number;
  readonly testPollMs?: number;
}

export function createSkillDraftAgentTools(
  db: KaijuDb,
  options: SkillDraftAgentToolOptions = {},
): SkillDraftAgentTools {
  let submit: TestPromptDeps["submit"] | undefined;
  let waits = { waitMs: options.testWaitMs, pollMs: options.testPollMs };
  const runMaxEvents = options.runMaxEvents ?? WIRE_DEFAULTS.runMaxEvents;
  return {
    use(late) {
      if (late.submit) submit = late.submit;
      if (late.testWaitMs !== undefined) waits = { ...waits, waitMs: late.testWaitMs };
      if (late.testPollMs !== undefined) waits = { ...waits, pollMs: late.testPollMs };
    },
    async handle(target, frame) {
      const t: AgentToolTarget = {
        teamId: target.teamId,
        userId: target.userId,
        threadId: frame.thread_id,
        runId: frame.run_id,
        toolCallId: frame.tool_call_id,
      };
      // `run_skill_draft_eval` only estimates: the member starts the eval. A `test_run_id` only reads.
      const startsRun = frame.tool === "test_skill_draft" && frame.input.test_run_id === undefined;
      const checked = await agentDraftContext(db, t, { startsRun });
      if (!checked.ok) return checked;
      const { ctx } = checked;
      switch (frame.tool) {
        case "read_skill_draft":
          return readForAgent(ctx, t, frame.input);
        case "edit_skill_draft": {
          const out = await editForAgent(ctx, t, frame.input);
          if (out.ok && out.result.applied === true && out.result.unchanged !== true)
            await recordSaved(db, runMaxEvents, t.teamId, frame, {
              draftId: String(out.result.draft_id),
              name: String(out.result.name),
              created: out.result.created === true,
            });
          return out;
        }
        case "test_skill_draft":
          if (!submit)
            return { ok: false, code: "unavailable", message: "Tests are not available here." };
          return testForAgent(
            {
              db,
              blobs: options.blobs,
              submit,
              ...(waits.waitMs === undefined ? {} : { waitMs: waits.waitMs }),
              ...(waits.pollMs === undefined ? {} : { pollMs: waits.pollMs }),
            },
            ctx,
            frame.input,
          );
        case "run_skill_draft_eval":
          return estimateForAgent(ctx, options.blobs, frame.input);
        case "suggest_cases":
          return suggestForAgent(ctx, frame.input.draft_id);
      }
    },
  };
}

/** A failure inside a tool as its answer (details in the server log only). */
export function failedOutcome(err: unknown, frame: SkillDraftToolFrame): AgentToolOutcome {
  logger.error({ err, run_id: frame.run_id, tool: frame.tool }, "skill draft tool failed");
  return { ok: false, code: "storage_failed", message: "The skill draft tool failed. Try again." };
}
