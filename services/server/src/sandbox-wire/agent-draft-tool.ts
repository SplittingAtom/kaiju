import { CAPABILITY_AGENT_DRAFT_TOOLS } from "@kaiju/protocol";
import type { AgentDraftToolFrame, ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import type { AGENT_DRAFT_REFUSALS } from "@kaiju/db";
import type { Logger } from "pino";
import { failedOutcome, type AgentToolOutcome } from "../agents/drafts/agent-tools/index.js";
import type { WireContext } from "./context.js";
import type { InFlight, ToolFrameSpec } from "./gated-frame.js";
import type { SandboxTarget } from "./types.js";

type Refusal = (typeof AGENT_DRAFT_REFUSALS)[number];

/**
 * `agent.draft_tool` (KOBE-1034) on one connection: accepted only if it announced
 * `agent_draft_tools`, the run is leased here and active, and this draft tool call was allowed here
 * for the same tool with the same canonical input (D-3), taken once: a replay is refused. A skill
 * eval's or scenario's sandbox is refused outright. The tool itself is `ctx.agentDraftAgentTools`,
 * which checks the run and the member's rights again against server state
 * (`agents/drafts/agent-tools/authorize.ts`). Gate refusals and refusals of a foreign, ended or
 * non-interactive run are audited as `sandbox.agent_draft_refused` (no names or content); every
 * frame is answered with `agent.draft_tool_result`.
 */
export interface AgentDraftToolConnection {
  readonly ctx: WireContext;
  readonly target: SandboxTarget;
  readonly sandboxId: string;
  readonly log: Pick<Logger, "error" | "warn">;
  /** Draft tool calls in flight on this connection (a test prompt waits for its reply). */
  readonly inFlight: InFlight;
  send(frame: ServerToSandboxFrame): boolean;
}

export function agentDraftToolSpec(
  c: AgentDraftToolConnection,
): ToolFrameSpec<AgentDraftToolFrame, "consume"> {
  const answer = (frame: AgentDraftToolFrame, out: AgentToolOutcome) =>
    c.send(
      out.ok
        ? {
            v: 1,
            type: "agent.draft_tool_result",
            request_id: frame.request_id,
            ok: true,
            op: "agent_draft_tool",
            tool: frame.tool,
            result: out.result,
          }
        : {
            v: 1,
            type: "agent.draft_tool_result",
            request_id: frame.request_id,
            ok: false,
            error: { code: out.code, message: out.message },
          },
    );
  const audit = (frame: AgentDraftToolFrame, reason: Refusal) =>
    c.ctx.auditAgentDraftRefused(c.target, c.sandboxId, {
      reason,
      runId: frame.run_id,
      toolCallId: frame.tool_call_id,
    });
  const refuse = (frame: AgentDraftToolFrame, reason: Refusal, message: string) => {
    audit(frame, reason);
    answer(frame, { ok: false, code: "not_allowed", message });
  };
  return {
    capabilities: [CAPABILITY_AGENT_DRAFT_TOOLS],
    allowance: "consume",
    inFlight: c.inFlight,
    beforeRun(frame) {
      // An eval's or scenario's sandbox never reaches agent drafts (the policy check denies first).
      if (c.target.evalThreadId === undefined) return false;
      refuse(frame, "not_interactive", "Evals and scenario runs never use agent drafts.");
      return true;
    },
    refuse(frame, refusal) {
      switch (refusal.stage) {
        case "capability":
          refuse(frame, "capability_missing", "This sandbox did not announce agent draft tools.");
          return;
        case "ended":
          refuse(frame, "run_not_active", "The run has ended, so nothing was done.");
          return;
        case "verdict": {
          const { verdict } = refusal;
          c.log.warn({ run_id: frame.run_id, verdict, security: true }, "agent.draft_tool refused");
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
            message: "Too many agent draft calls at once. Try again.",
          });
          return;
      }
    },
    afterAllowance(frame) {
      if (c.ctx.agentDraftAgentTools) return false;
      answer(frame, {
        ok: false,
        code: "unavailable",
        message: "Agent drafts are not available here.",
      });
      return true;
    },
    act(frame) {
      const tools = c.ctx.agentDraftAgentTools;
      if (!tools) return; // checked after the allowance
      return tools
        .handle(c.target, frame)
        .catch((err: unknown) => failedOutcome(err, frame))
        .then((out) => {
          if (!out.ok && out.refusal !== undefined) audit(frame, out.refusal);
          answer(frame, out);
        });
    },
  };
}
