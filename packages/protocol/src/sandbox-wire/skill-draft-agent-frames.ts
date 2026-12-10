import { z } from "zod";
import { idSchema, uuidSchema } from "../common.js";
import {
  skillDraftAgentFailFields,
  skillDraftAgentOkFields,
  withSkillDraftAgentCall,
} from "../skill-draft-agent-tools.js";
import { SANDBOX_WIRE_VERSION } from "./connection.js";

/**
 * Agent skill draft tool frames (KOBE-962, skill-draft-agent-tools.ts), behind hello capability
 * `skill_draft_tools`.
 *
 * Sandbox -> server: a draft tool call kaiju-policy let through. Nothing is pushed first: the call
 * is its input. Answered by `skill.draft_tool_result` for the same `request_id`.
 */
export const skillDraftToolFrameSchema = withSkillDraftAgentCall({
  v: z.literal(SANDBOX_WIRE_VERSION),
  type: z.literal("skill.draft_tool"),
  request_id: idSchema,
  run_id: uuidSchema,
  thread_id: uuidSchema,
  tool_call_id: idSchema,
});

/** Server -> sandbox; `error.code` is open (known: `SKILL_DRAFT_AGENT_ERROR_CODES`). */
export const skillDraftToolResultFrameSchema = z.union([
  z.strictObject({
    v: z.literal(SANDBOX_WIRE_VERSION),
    type: z.literal("skill.draft_tool_result"),
    request_id: idSchema,
    ...skillDraftAgentOkFields,
  }),
  z.strictObject({
    v: z.literal(SANDBOX_WIRE_VERSION),
    type: z.literal("skill.draft_tool_result"),
    request_id: idSchema,
    ...skillDraftAgentFailFields,
  }),
]);

export type SkillDraftToolFrame = z.infer<typeof skillDraftToolFrameSchema>;
export type SkillDraftToolResultFrame = z.infer<typeof skillDraftToolResultFrameSchema>;
