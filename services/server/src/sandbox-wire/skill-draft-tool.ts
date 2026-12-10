import { CAPABILITY_SKILL_DRAFT_TOOLS } from "@kaiju/protocol";
import type { ServerToSandboxFrame, SkillDraftToolFrame } from "@kaiju/protocol/sandbox-wire";
import type { Logger } from "pino";
import { failedOutcome, type AgentToolOutcome } from "../skills/drafts/agent-tools/index.js";
import type { SkillDraftRefusal } from "../skills/drafts/tool.js";
import type { WireContext } from "./context.js";
import type { InFlight, ToolFrameSpec } from "./gated-frame.js";
import type { SandboxTarget } from "./types.js";

/**
 * `skill.draft_tool` (KOBE-962) on one connection: accepted only if it announced
 * `skill_draft_tools`, the run is leased here and active, and this draft tool call was allowed here
 * for the same tool with the same canonical input (D-3), taken once: a replay is refused. The tool
 * itself is `ctx.skillDraftAgentTools`, which checks the run and the member's rights again against
 * server state. Gate refusals and refusals of a foreign or ended run are audited as
 * `sandbox.skill_draft_refused` (no names, paths or content); every frame is answered with
 * `skill.draft_tool_result`.
 */
export interface SkillDraftToolConnection {
  readonly ctx: WireContext;
  readonly target: SandboxTarget;
  readonly sandboxId: string;
  readonly log: Pick<Logger, "error" | "warn">;
  /** Draft tool calls in flight on this connection (a test prompt waits for its reply). */
  readonly inFlight: InFlight;
  send(frame: ServerToSandboxFrame): boolean;
}

export function skillDraftToolSpec(
  c: SkillDraftToolConnection,
): ToolFrameSpec<SkillDraftToolFrame, "consume"> {
  const answer = (frame: SkillDraftToolFrame, out: AgentToolOutcome) =>
    c.send(
      out.ok
        ? {
            v: 1,
            type: "skill.draft_tool_result",
            request_id: frame.request_id,
            ok: true,
            op: "skill_draft_tool",
            tool: frame.tool,
            result: out.result,
          }
        : {
            v: 1,
            type: "skill.draft_tool_result",
            request_id: frame.request_id,
            ok: false,
            error: { code: out.code, message: out.message },
          },
    );
  const audit = (frame: SkillDraftToolFrame, reason: SkillDraftRefusal) =>
    c.ctx.auditSkillDraftRefused(c.target, c.sandboxId, {
      reason,
      runId: frame.run_id,
      toolCallId: frame.tool_call_id,
    });
  const refuse = (frame: SkillDraftToolFrame, reason: SkillDraftRefusal, message: string) => {
    audit(frame, reason);
    answer(frame, { ok: false, code: "not_allowed", message });
  };
  return {
    capabilities: [CAPABILITY_SKILL_DRAFT_TOOLS],
    allowance: "consume",
    inFlight: c.inFlight,
    beforeRun(frame) {
      // A skill eval's sandbox never reaches the member's drafts (the policy check denies first).
      if (c.target.evalThreadId === undefined) return false;
      refuse(frame, "not_allowed", "Skill evals never use skill drafts.");
      return true;
    },
    refuse(frame, refusal) {
      switch (refusal.stage) {
        case "capability":
          refuse(frame, "capability_missing", "This sandbox did not announce skill draft tools.");
          return;
        case "ended":
          refuse(frame, "run_not_active", "The run has ended, so nothing was done.");
          return;
        case "verdict": {
          const { verdict } = refusal;
          c.log.warn({ run_id: frame.run_id, verdict, security: true }, "skill.draft_tool refused");
          refuse(
            frame,
            verdict,
            verdict === "input_mismatch"
              ? "The request differs from the call that was allowed."
              : verdict === "replayed"
                ? "This tool call was already used."
                : "This tool call was not allowed for this tool.",
          );
          return;
        }
        case "busy":
          answer(frame, {
            ok: false,
            code: "unavailable",
            message: "Too many skill draft calls at once. Try again.",
          });
          return;
      }
    },
    afterAllowance(frame) {
      if (c.ctx.skillDraftAgentTools) return false;
      answer(frame, {
        ok: false,
        code: "unavailable",
        message: "Skill drafts are not available here.",
      });
      return true;
    },
    act(frame) {
      const tools = c.ctx.skillDraftAgentTools;
      if (!tools) return; // checked after the allowance
      return tools
        .handle(c.target, frame)
        .catch((err: unknown) => failedOutcome(err, frame))
        .then((out) => {
          if (!out.ok && out.refusal !== undefined)
            audit(frame, out.refusal === "run_not_active" ? "run_not_active" : "not_allowed");
          answer(frame, out);
        });
    },
  };
}
