import { z } from "zod";
import { SEMANTIC_MEMORY_BLOCK_MAX_BYTES, SEMANTIC_MEMORY_BLOCK_MIN_BYTES } from "@kaiju/protocol";
import { PREVIEW_PROMPT_MAX_CHARS, type PreviewErrorCode } from "./guard.js";
import type { PreviewInput, PreviewViewpoint } from "./types.js";

/**
 * The Memory Workbench preview routes' request (KOBE-957, spec §5.2): one body for the three
 * levels (`/v1/memory/workbench/preview`, `/v1/team/memory/workbench/preview`,
 * `/v1/site/memory/workbench/preview`). The level's route decides which fields it accepts; the
 * answer is the engine's `PreviewResult` as is.
 */

const viewpointSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("self") }),
  z.strictObject({ kind: z.literal("all_members") }),
  z.strictObject({ kind: z.literal("member"), user_id: z.uuid() }),
]);

export const memoryPreviewRequestSchema = z.strictObject({
  /** The message the agent would get. */
  prompt: z
    .string()
    .max(PREVIEW_PROMPT_MAX_CHARS)
    .refine((s) => s.trim() !== "", "type a prompt"),
  /** Whose view (MW-7): `self` in My memory; `all_members` (default) or `member` in the consoles. */
  viewpoint: viewpointSchema.optional(),
  /** The agent whose current version's Memory setting applies (MW-12). */
  agent: z.strictObject({ scope: z.enum(["team", "site"]), id: z.uuid() }).optional(),
  /** A new conversation in this project. */
  project_id: z.uuid().optional(),
  /** Start from one of the viewer's own past messages (MW-9): its run id. */
  source_run_id: z.uuid().optional(),
  /** For this preview only (MW-12). */
  budget_kib: z
    .number()
    .int()
    .min(SEMANTIC_MEMORY_BLOCK_MIN_BYTES / 1024)
    .max(SEMANTIC_MEMORY_BLOCK_MAX_BYTES / 1024)
    .optional(),
  /** Wait for the vector leg instead of the run's 45 ms (MW-D2). */
  wait_for_vectors: z.boolean().optional(),
  /** Site level: the Workspace to preview (one the viewer is a member of, MW-16). */
  workspace_id: z.uuid().optional(),
  /** Site level: Policy and Site memories only, no Workspace (MW-15). */
  site_layers_only: z.boolean().optional(),
});
export type MemoryPreviewRequest = z.infer<typeof memoryPreviewRequestSchema>;

export function viewpointOf(
  v: MemoryPreviewRequest["viewpoint"],
  fallback: PreviewViewpoint,
): PreviewViewpoint {
  if (v === undefined) return fallback;
  return v.kind === "member" ? { kind: "member", userId: v.user_id } : { kind: v.kind };
}

/** The engine's input for a Workspace preview. */
export function previewInputOf(
  body: MemoryPreviewRequest,
  teamId: string,
  viewpoint: PreviewViewpoint,
): PreviewInput {
  return {
    teamId,
    viewpoint,
    prompt: body.prompt,
    ...(body.agent ? { agent: body.agent } : {}),
    ...(body.project_id ? { projectId: body.project_id } : {}),
    ...(body.source_run_id ? { sourceRunId: body.source_run_id } : {}),
    ...(body.budget_kib !== undefined ? { budgetKib: body.budget_kib } : {}),
    ...(body.wait_for_vectors ? { waitForVectors: true } : {}),
  };
}

/** The HTTP status of each engine refusal. */
export const PREVIEW_ERROR_STATUS: Readonly<Record<PreviewErrorCode, 400 | 403 | 404 | 409 | 429>> =
  {
    invalid_prompt: 400,
    invalid_budget: 400,
    not_a_member: 403,
    not_allowed: 403,
    rate_limited: 429,
    agent_not_found: 404,
    member_not_found: 404,
    project_not_found: 404,
    message_not_found: 404,
    workspace_pending_deletion: 409,
  };
