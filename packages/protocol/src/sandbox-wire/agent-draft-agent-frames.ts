import { z } from "zod";
import { idSchema, uuidSchema } from "../common.js";
import {
  agentDraftAgentFailFields,
  agentDraftAgentOkFields,
  withAgentDraftAgentCall,
} from "../agent-draft-agent-tools.js";
import { SANDBOX_WIRE_VERSION } from "./connection.js";

/**
 * Agent draft tool frames (KOBE-1034, agent-draft-agent-tools.ts), behind hello capability
 * `agent_draft_tools`.
 *
 * Sandbox -> server: an agent draft tool call kaiju-policy let through. Nothing is pushed first:
 * the call is its input. Answered by `agent.draft_tool_result` for the same `request_id`.
 */
export const agentDraftToolFrameSchema = withAgentDraftAgentCall({
  v: z.literal(SANDBOX_WIRE_VERSION),
  type: z.literal("agent.draft_tool"),
  request_id: idSchema,
  run_id: uuidSchema,
  thread_id: uuidSchema,
  tool_call_id: idSchema,
});

/** Server -> sandbox; `error.code` is open (known: `AGENT_DRAFT_AGENT_ERROR_CODES`). */
export const agentDraftToolResultFrameSchema = z.union([
  z.strictObject({
    v: z.literal(SANDBOX_WIRE_VERSION),
    type: z.literal("agent.draft_tool_result"),
    request_id: idSchema,
    ...agentDraftAgentOkFields,
  }),
  z.strictObject({
    v: z.literal(SANDBOX_WIRE_VERSION),
    type: z.literal("agent.draft_tool_result"),
    request_id: idSchema,
    ...agentDraftAgentFailFields,
  }),
]);

export type AgentDraftToolFrame = z.infer<typeof agentDraftToolFrameSchema>;
export type AgentDraftToolResultFrame = z.infer<typeof agentDraftToolResultFrameSchema>;
