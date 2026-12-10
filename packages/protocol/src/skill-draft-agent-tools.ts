import { z } from "zod";
import { idSchema, uuidSchema } from "./common.js";
import { SKILL_NAME_PATTERN } from "./skill-package/layout.js";

/**
 * Agent skill draft tools (KOBE-962, skill builder SB-8, SB-11, SB-14, SB-D2): the chat agent works
 * on the member's draft in Kaiju's database, the one source of truth, instead of pushing a folder.
 * Additive: an agent without {@link CAPABILITY_SKILL_DRAFT_TOOLS} never registers the tools, and
 * the server refuses the frame from a connection that did not announce it.
 *
 * Every call runs through kaiju-policy `policy.check` first (deny and ask rules apply), then
 * kaiju-tools sends `{op:"skill.draft_tool"}` on fd 4, the agent forwards it as a
 * `skill.draft_tool` frame and relays the server's `skill.draft_tool_result`. The server checks the
 * capability, the run (this member's own active message run, never a skill eval or a Workbench
 * test chat) and the allowed call (same tool, same canonical input, taken once), then acts as the
 * run's member: only drafts that member may edit.
 *
 * - `read_skill_draft`: the draft's files (and the text of the paths asked for) at its revision;
 *   without `draft_id`, the drafts of this conversation.
 * - `edit_skill_draft`: file changes (create, replace, patch, delete) at `rev`; without `draft_id`
 *   it starts a new draft from this conversation. A stale `rev` changes nothing and answers the
 *   current files. Each agent turn on a draft is one revision.
 * - `test_skill_draft`: one prompt in a new Workbench test chat of the draft (no confirmation,
 *   SB-14); waits a while for the reply, else answers the run to read later.
 * - `run_skill_draft_eval`: the cost estimate only. The member starts the eval (Run in the chat's
 *   card or the Workbench); the agent never does (SB-14).
 * - `suggest_cases`: trigger cases for `evals/cases.yaml`; writes nothing.
 */

/** `hello.capabilities` entry of an agent that registers the draft tools. */
export const CAPABILITY_SKILL_DRAFT_TOOLS = "skill_draft_tools";

export const READ_SKILL_DRAFT_TOOL = "read_skill_draft";
export const EDIT_SKILL_DRAFT_TOOL = "edit_skill_draft";
export const TEST_SKILL_DRAFT_TOOL = "test_skill_draft";
export const RUN_SKILL_DRAFT_EVAL_TOOL = "run_skill_draft_eval";
export const SUGGEST_CASES_TOOL = "suggest_cases";
export const SKILL_DRAFT_AGENT_TOOLS = [
  READ_SKILL_DRAFT_TOOL,
  EDIT_SKILL_DRAFT_TOOL,
  TEST_SKILL_DRAFT_TOOL,
  RUN_SKILL_DRAFT_EVAL_TOOL,
  SUGGEST_CASES_TOOL,
] as const;
export type SkillDraftAgentTool = (typeof SKILL_DRAFT_AGENT_TOOLS)[number];

/** A draft file path as the tools take it (the server applies the draft's own path rules). */
export const SKILL_DRAFT_AGENT_PATH_MAX = 512;
/** Paths one `read_skill_draft` may ask the text of. */
export const SKILL_DRAFT_READ_PATHS_MAX = 50;
/** Changes in one `edit_skill_draft` call. */
export const SKILL_DRAFT_EDIT_CHANGES_MAX = 50;
/** One file's new text (the agent writes text only; binary assets come from the builder). */
export const SKILL_DRAFT_EDIT_CONTENT_MAX = 512 * 1024;
/** Replacements in one `patch` change. */
export const SKILL_DRAFT_PATCH_EDITS_MAX = 20;
export const SKILL_DRAFT_EDIT_SUMMARY_MAX = 200;
export const SKILL_DRAFT_TEST_PROMPT_MAX = 8000;
/** How long the server waits for a test prompt's reply before answering "still running". */
export const SKILL_DRAFT_TEST_WAIT_MS = 120_000;
/**
 * The serialized `result` stays under this, so the kaiju-tools reply line (64 KiB on fd 4) always
 * fits: the server leaves file text out (and says so) rather than overflow.
 */
export const SKILL_DRAFT_AGENT_RESULT_MAX_BYTES = 48 * 1024;

const draftPath = z.string().min(1).max(SKILL_DRAFT_AGENT_PATH_MAX);

export const readSkillDraftInputSchema = z.strictObject({
  draft_id: uuidSchema.optional(),
  paths: z.array(draftPath).max(SKILL_DRAFT_READ_PATHS_MAX).optional(),
});

const fileText = z.string().max(SKILL_DRAFT_EDIT_CONTENT_MAX);
export const skillDraftFileChangeSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), path: draftPath, content: fileText }),
  z.strictObject({ op: z.literal("replace"), path: draftPath, content: fileText }),
  z.strictObject({
    op: z.literal("patch"),
    path: draftPath,
    edits: z
      .array(
        z.strictObject({
          old_text: z.string().min(1).max(SKILL_DRAFT_EDIT_CONTENT_MAX),
          new_text: z.string().max(SKILL_DRAFT_EDIT_CONTENT_MAX),
        }),
      )
      .min(1)
      .max(SKILL_DRAFT_PATCH_EDITS_MAX),
  }),
  z.strictObject({ op: z.literal("delete"), path: draftPath }),
]);
export type SkillDraftFileChange = z.infer<typeof skillDraftFileChangeSchema>;

export const editSkillDraftInputSchema = z
  .strictObject({
    draft_id: uuidSchema.optional(),
    /** The revision the changes were made against; required with `draft_id`. */
    rev: z.number().int().positive().optional(),
    summary: z.string().max(SKILL_DRAFT_EDIT_SUMMARY_MAX).optional(),
    changes: z.array(skillDraftFileChangeSchema).min(1).max(SKILL_DRAFT_EDIT_CHANGES_MAX),
  })
  .refine((v) => v.draft_id === undefined || v.rev !== undefined, "rev is required with draft_id")
  .refine((v) => v.draft_id !== undefined || v.rev === undefined, "rev needs a draft_id")
  .refine(
    (v) => new Set(v.changes.map((c) => c.path)).size === v.changes.length,
    "each path at most once per call",
  );
export type EditSkillDraftInput = z.infer<typeof editSkillDraftInputSchema>;

export const testSkillDraftInputSchema = z
  .strictObject({
    draft_id: uuidSchema,
    prompt: z.string().min(1).max(SKILL_DRAFT_TEST_PROMPT_MAX).optional(),
    /** A test started earlier: read its reply instead of starting another. */
    test_run_id: uuidSchema.optional(),
  })
  .refine(
    (v) => (v.prompt === undefined) !== (v.test_run_id === undefined),
    "give prompt or test_run_id",
  );
export type TestSkillDraftInput = z.infer<typeof testSkillDraftInputSchema>;

export const runSkillDraftEvalInputSchema = z.strictObject({
  draft_id: uuidSchema,
  mode: z.enum(["full", "with_only"]).optional(),
});
export type RunSkillDraftEvalInput = z.infer<typeof runSkillDraftEvalInputSchema>;

export const suggestCasesInputSchema = z.strictObject({ draft_id: uuidSchema });

/** The policy check's input schema per tool (server `tool-inputs.ts`). */
export const skillDraftAgentToolInputSchema = {
  [READ_SKILL_DRAFT_TOOL]: readSkillDraftInputSchema,
  [EDIT_SKILL_DRAFT_TOOL]: editSkillDraftInputSchema,
  [TEST_SKILL_DRAFT_TOOL]: testSkillDraftInputSchema,
  [RUN_SKILL_DRAFT_EVAL_TOOL]: runSkillDraftEvalInputSchema,
  [SUGGEST_CASES_TOOL]: suggestCasesInputSchema,
} as const;

/**
 * `shape` plus one tool and its own input, for each tool: the call as a frame or a kaiju-tools
 * request carries it (a union, so the input is checked against its tool's schema).
 */
export function withSkillDraftAgentCall<S extends z.ZodRawShape>(shape: S) {
  const call = <T extends SkillDraftAgentTool>(tool: T) =>
    z.strictObject({
      ...shape,
      tool: z.literal(tool),
      input: skillDraftAgentToolInputSchema[tool],
    });
  return z.union([
    call(READ_SKILL_DRAFT_TOOL),
    call(EDIT_SKILL_DRAFT_TOOL),
    call(TEST_SKILL_DRAFT_TOOL),
    call(RUN_SKILL_DRAFT_EVAL_TOOL),
    call(SUGGEST_CASES_TOOL),
  ]);
}
export const skillDraftAgentCallSchema = withSkillDraftAgentCall({});
export type SkillDraftAgentCall = z.infer<typeof skillDraftAgentCallSchema>;

/** Server answer codes; open on the sandbox side (any `^[a-z][a-z0-9_]{0,63}$` decodes). */
export const SKILL_DRAFT_AGENT_ERROR_CODES = [
  "not_allowed",
  "not_found",
  "forbidden",
  "invalid_input",
  "invalid_path",
  "invalid_skill",
  "patch_failed",
  "too_large",
  "too_many_files",
  "draft_limit",
  "agent_turn",
  "rate_limited",
  "unavailable",
  "storage_failed",
] as const;

export const skillDraftAgentErrorSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  message: z.string().max(2000),
});

/**
 * Success answer (frame and kaiju-tools response, flat). `result` is the tool's JSON answer, built
 * by the server and bounded by {@link SKILL_DRAFT_AGENT_RESULT_MAX_BYTES}; the extension fences
 * the draft text in it as untrusted data.
 */
export const skillDraftAgentOkFields = {
  ok: z.literal(true),
  op: z.literal("skill_draft_tool"),
  tool: z.enum(SKILL_DRAFT_AGENT_TOOLS),
  result: z.record(z.string(), z.unknown()),
} as const;
export const skillDraftAgentFailFields = {
  ok: z.literal(false),
  error: skillDraftAgentErrorSchema,
} as const;

/** kaiju-tools request (fd 4); member of `kaijuToolsRequestSchema`. */
export const skillDraftAgentToolsRequestSchema = withSkillDraftAgentCall({
  id: idSchema,
  op: z.literal("skill.draft_tool"),
  tool_call_id: idSchema,
});
export type SkillDraftAgentToolsRequest = z.infer<typeof skillDraftAgentToolsRequestSchema>;

// ------------------------------------------------------------------ SB-10: the agent is told

/** Drafts, paths and summaries one `run.start.skill_draft_changes` carries at most. */
export const SKILL_DRAFT_CHANGES_DRAFTS_MAX = 10;
export const SKILL_DRAFT_CHANGES_PATHS_MAX = 50;
export const SKILL_DRAFT_CHANGES_SUMMARIES_MAX = 5;

/**
 * What members changed in a draft this conversation's agent works on since the agent last saw it
 * (KOBE-962, SB-10): paths and the revisions' one-line summaries, never content. Untrusted text
 * (paths and summaries are the members' own): the agent fences it.
 */
export const skillDraftChangeNoteSchema = z.strictObject({
  draft_id: uuidSchema,
  name: z.string().regex(SKILL_NAME_PATTERN),
  rev: z.number().int().positive(),
  changes: z
    .array(
      z.strictObject({
        path: draftPath,
        kind: z.enum(["added", "edited", "deleted"]),
      }),
    )
    .max(SKILL_DRAFT_CHANGES_PATHS_MAX),
  /** More paths changed than listed. */
  more: z.number().int().nonnegative(),
  summaries: z
    .array(z.string().max(SKILL_DRAFT_EDIT_SUMMARY_MAX))
    .max(SKILL_DRAFT_CHANGES_SUMMARIES_MAX),
});
export type SkillDraftChangeNote = z.infer<typeof skillDraftChangeNoteSchema>;
