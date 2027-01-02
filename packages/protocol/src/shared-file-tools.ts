import { z } from "zod";
import { idSchema, uuidSchema } from "./common.js";
import { projectSlugSchema } from "./projects.js";
import { sha256HexSchema, workspacePathSchema } from "./workspace-paths.js";

/**
 * The agent's tools for shared files (KOBE-1211; Shared Folders SV3, SV4, AP1, AP5):
 * `save_shared_files` and `delete_shared_files`, for the shared folders attached to the conversation
 * and for its own project when that saves directly. The mounted copy stays read-only; the agent
 * prepares files in My files and the server saves them.
 *
 * One call is one version and one approval, unless a rule allows saving there. The policy check lets the call through without asking;
 * the server then builds the approval's input itself ({@link saveSharedFilesApprovalSchema}): the
 * place, and every file with the SHA-256 of its new content and of the version it started from. It
 * is signed over that, and saved only as that. The result waits for the member's decision.
 */

/**
 * `hello.capabilities` entry of an agent that registers both tools. Without it the server refuses
 * their frames and leaves `run.start.project.saves_directly` out.
 */
export const CAPABILITY_SHARED_FILE_TOOLS = "shared_file_tools";

export const SAVE_SHARED_FILES_TOOL = "save_shared_files";
export const DELETE_SHARED_FILES_TOOL = "delete_shared_files";
export const SHARED_FILE_TOOLS = [SAVE_SHARED_FILES_TOOL, DELETE_SHARED_FILES_TOOL] as const;
export type SharedFileTool = (typeof SHARED_FILE_TOOLS)[number];

export const isSharedFileTool = (tool: string): tool is SharedFileTool =>
  (SHARED_FILE_TOOLS as readonly string[]).includes(tool);

/**
 * Tools a person approves every time: no allow rule, remembered approval or Dangerous agent lifts
 * their prompt, and a run that can't ask is refused. Deleting and moving stay here for good (AP5).
 * `save_shared_files` may be allowed for one folder at a time (KOBE-1212, save-rules.ts).
 */
export const ALWAYS_ASK_TOOLS: readonly string[] = [DELETE_SHARED_FILES_TOOL];

/** Files in one call: what one card can still show. */
export const SHARED_FILES_PER_CALL_MAX = 100;
export const SHARED_FILES_MESSAGE_MAX = 500;

/** The version's message: one line. Checked, never changed: the allowed input is bound by hash. */
const messageSchema = z
  .string()
  .max(SHARED_FILES_MESSAGE_MAX)
  .regex(/\S/u, "empty")
  // eslint-disable-next-line no-control-regex
  .regex(/^[^\u0000-\u001f\u007f\u2028\u2029]*$/u, "one line, without control characters");
/**
 * The folder's path in the sandbox, `/workspace/projects/<slug>`. One spelling only, so a deny or ask
 * rule on a folder can't be passed by with another.
 */
const folderSchema = z
  .string()
  .max(200)
  .regex(/^\/workspace\/projects\/[a-z0-9][a-z0-9-]*$/, "expected /workspace/projects/<folder>");

export const saveSharedFilesInputSchema = z.strictObject({
  folder: folderSchema,
  message: messageSchema,
  files: z
    .array(
      z.strictObject({
        /** Where the file goes, inside the folder. */
        path: workspacePathSchema,
        /** The prepared file in My files: a path under `/workspace`. */
        from: z.string().min(1).max(1100),
        /** The version the agent read; absent: a new file. */
        base_sha256: sha256HexSchema.optional(),
      }),
    )
    .min(1)
    .max(SHARED_FILES_PER_CALL_MAX),
});
export type SaveSharedFilesInput = z.infer<typeof saveSharedFilesInputSchema>;

export const deleteSharedFilesInputSchema = z.strictObject({
  folder: folderSchema,
  message: messageSchema,
  files: z
    .array(
      z.strictObject({
        path: workspacePathSchema,
        base_sha256: sha256HexSchema,
        /** Rename or move the file to this path in the folder instead (nothing may be there). */
        move_to: workspacePathSchema.optional(),
      }),
    )
    .min(1)
    .max(SHARED_FILES_PER_CALL_MAX),
});
export type DeleteSharedFilesInput = z.infer<typeof deleteSharedFilesInputSchema>;

export const sharedFileToolInputSchema = {
  [SAVE_SHARED_FILES_TOOL]: saveSharedFilesInputSchema,
  [DELETE_SHARED_FILES_TOOL]: deleteSharedFilesInputSchema,
} as const;

// ----------------------------------------------------------------------------- the approval

export const sharedFilesPlaceSchema = z.strictObject({
  kind: z.enum(["folder", "project"]),
  id: uuidSchema,
  slug: projectSlugSchema,
  /** As it was when the approval was asked. */
  name: z.string(),
});
export type SharedFilesPlace = z.infer<typeof sharedFilesPlaceSchema>;

const approvalShape = {
  place: sharedFilesPlaceSchema,
  /** The version the files were compared with; `before` of a comparison is read there. 0: none. */
  base_seq: z.number().int().nonnegative(),
  message: messageSchema,
};

/** What a `save_shared_files` approval is signed over. Built by the server, never the sandbox. */
export const saveSharedFilesApprovalSchema = z.strictObject({
  ...approvalShape,
  files: z.array(
    z.strictObject({
      path: workspacePathSchema,
      /** In My files. */
      from: workspacePathSchema,
      /** The content that is saved; nothing else ever is under this approval. */
      sha256: sha256HexSchema,
      size_bytes: z.number().int().nonnegative(),
      executable: z.boolean(),
      /** The version it replaces; null: a new file. */
      base_sha256: sha256HexSchema.nullable(),
    }),
  ),
});
export type SaveSharedFilesApproval = z.infer<typeof saveSharedFilesApprovalSchema>;

/** What a `delete_shared_files` approval is signed over. */
export const deleteSharedFilesApprovalSchema = z.strictObject({
  ...approvalShape,
  files: z.array(
    z.strictObject({
      path: workspacePathSchema,
      base_sha256: sha256HexSchema,
      /** Moved there; null: deleted. */
      move_to: workspacePathSchema.nullable(),
    }),
  ),
});
export type DeleteSharedFilesApproval = z.infer<typeof deleteSharedFilesApprovalSchema>;

/** One side of a comparison, or why it can't be shown. */
export const sharedFileSideSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("text"), text: z.string() }),
  /** There is no such side: a new file has no `before`, a deleted one no `after`. */
  z.strictObject({ status: z.literal("none") }),
  z.strictObject({ status: z.literal("binary") }),
  z.strictObject({ status: z.literal("too_large") }),
  /** The file in My files is another one by now; approving saves nothing. */
  z.strictObject({ status: z.literal("changed") }),
  z.strictObject({ status: z.literal("unavailable") }),
]);
export type SharedFileSide = z.infer<typeof sharedFileSideSchema>;

/**
 * `GET /v1/approvals/:id/files/:index`: one file of a shared files approval, before and after, each
 * only as the content the approval names by its hash. For the run's user.
 */
export const sharedFileComparisonSchema = z.strictObject({
  path: workspacePathSchema,
  before: sharedFileSideSchema,
  after: sharedFileSideSchema,
});
export type SharedFileComparison = z.infer<typeof sharedFileComparisonSchema>;
/** The largest side shown as text. */
export const SHARED_FILE_COMPARE_MAX_BYTES = 1024 * 1024;

// ----------------------------------------------------------------------------- the answer

/** `unchanged`: the files already are as the call would make them; nobody was asked. */
export const sharedFilesOutcomeSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("saved"),
    /** The new version. */
    seq: z.number().int().positive(),
    /** Files written, deleted or moved. */
    files: z.number().int().positive(),
  }),
  z.strictObject({ status: z.literal("unchanged") }),
]);
export type SharedFilesOutcome = z.infer<typeof sharedFilesOutcomeSchema>;

export const sharedFilesOkFields = {
  ok: z.literal(true),
  op: z.literal("shared_files"),
  outcome: sharedFilesOutcomeSchema,
} as const;
/** Open on the sandbox side; the message is for the model. */
export const sharedFilesFailFields = {
  ok: z.literal(false),
  error: z.strictObject({
    code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    message: z.string().max(2000),
  }),
} as const;

export const sharedFilesCallShape = {
  save: {
    tool: z.literal(SAVE_SHARED_FILES_TOOL),
    input: saveSharedFilesInputSchema,
  },
  delete: {
    tool: z.literal(DELETE_SHARED_FILES_TOOL),
    input: deleteSharedFilesInputSchema,
  },
} as const;

/** kaiju-tools requests (fd 4); members of the tools request union. */
export const sharedFilesToolsRequestSchema = z.union([
  z.strictObject({
    id: idSchema,
    op: z.literal("shared.files"),
    tool_call_id: idSchema,
    ...sharedFilesCallShape.save,
  }),
  z.strictObject({
    id: idSchema,
    op: z.literal("shared.files"),
    tool_call_id: idSchema,
    ...sharedFilesCallShape.delete,
  }),
]);
export type SharedFilesToolsRequest = z.infer<typeof sharedFilesToolsRequestSchema>;
