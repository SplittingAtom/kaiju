import { z } from "zod";
import { idSchema, timestampSchema, utf8ByteLength, uuidSchema } from "./common.js";
import { workspaceFileEntrySchema } from "./files.js";
import { sha256HexSchema, workspacePathSchema } from "./workspace-paths.js";

/**
 * File editor contract (KOBE-462; decisions FE1..FE12 in docs/specs/file-editor.md). Additive: an
 * agent without {@link CAPABILITY_FILE_EDITS} never registers `propose_file_edit` and never gets
 * `run.start.viewing`; old clients never send `viewing` and never call the save route.
 *
 * Three parts:
 * - the save route (REST, below): the member replaces a text file of their own workspace with the
 *   content their editor holds, given the version (SHA-256) the editor loaded; 409 on conflict;
 * - viewed-file context: a message may say which workspace file the member is looking at
 *   (`viewing`); the server adds a bounded, fenced, untrusted copy of it to that run's context;
 * - `propose_file_edit`: the model proposes a whole new content for a workspace file (or edits
 *   the server applies to its base, KOBE-879). It writes
 *   nothing; the server records the proposal as a `file.edit_proposed` run event and the member
 *   reviews it as a diff and commits (or not) through the save route.
 */

/** `hello.capabilities` entry of an agent that registers `propose_file_edit` and takes `run.start.viewing`. */
export const CAPABILITY_FILE_EDITS = "file_edits";
export const PROPOSE_FILE_EDIT_TOOL = "propose_file_edit";

/**
 * Largest proposed content (UTF-8 bytes), for whole content and for edits (KOBE-943: 512 KiB,
 * was 128 KiB). The proposal travels whole in one run event: see
 * {@link FILE_EDIT_EVENT_PAYLOAD_MAX_BYTES}.
 */
export const FILE_EDIT_CONTENT_MAX_BYTES = 512 * 1024;
/**
 * Largest `file.edit_proposed` event payload (UTF-8 JSON; KOBE-943), the one event type allowed
 * above `EVENT_PAYLOAD_MAX_BYTES` (events.ts `EVENT_PAYLOAD_MAX_BYTES_BY_TYPE`): the content as
 * JSON may take twice its bytes (every byte a newline, quote or backslash), plus 64 KiB for the
 * path, summary and ids. Content that escapes larger (control characters) is refused `too_large`.
 */
export const FILE_EDIT_EVENT_PAYLOAD_MAX_BYTES = 2 * FILE_EDIT_CONTENT_MAX_BYTES + 64 * 1024;
export const FILE_EDIT_SUMMARY_MAX = 500;
/** Longest path the model may name (absolute `/workspace/...` or relative), as `share_file`. */
export const FILE_EDIT_PATH_MAX = 1024;
/** Bytes of the viewed file the run's context carries; the rest is cut (`truncated`). */
export const VIEWING_CONTENT_MAX_BYTES = 32 * 1024;

/** `/workspace/notes.md` or `notes.md` -> `notes.md`; undefined when it is not a workspace path. */
export function workspaceToolPath(path: string): string | undefined {
  const relative = path.startsWith("/workspace/") ? path.slice("/workspace/".length) : path;
  const parsed = workspacePathSchema.safeParse(relative);
  return parsed.success ? relative : undefined;
}

// ----------------------------------------------------------------------------- viewed file

/**
 * `submitMessageBodySchema.viewing` (run-orchestrator.ts): the workspace file the member has open
 * in the artifact column when sending. Only for the member's own messages; the server resolves it
 * in the sender's (= the thread owner's) workspace and never stores it in the message text.
 */
export const messageViewingSchema = z.strictObject({ path: workspacePathSchema });
export type MessageViewing = z.infer<typeof messageViewingSchema>;

/**
 * `run.start.viewing`: the viewed file as the server read it when the message was sent (the synced
 * copy). `content` is its first {@link VIEWING_CONTENT_MAX_BYTES} as text, absent when the file is
 * not text (not UTF-8, or holds NUL); `truncated` says the file is longer than `content`. The
 * agent fences it as untrusted data in that run's system prompt only.
 */
export const runViewingContextSchema = z.strictObject({
  path: workspacePathSchema,
  sha256: sha256HexSchema,
  size: z.number().int().nonnegative(),
  content: z
    .string()
    .refine((s) => utf8ByteLength(s) <= VIEWING_CONTENT_MAX_BYTES, "viewing content too large")
    .optional(),
  truncated: z.boolean(),
});
export type RunViewingContext = z.infer<typeof runViewingContextSchema>;

// ----------------------------------------------------------------------------- REST: save

/**
 * `PUT /v1/workspace/file?path=&base_sha256=`, body = the file's new bytes (any content type; the
 * editor sends `text/plain; charset=utf-8`), `Content-Length` required. Replaces an existing file
 * of the caller's own workspace when its synced copy still has `base_sha256` (the version the
 * editor loaded: `sha256` of the listing entry). Same path rules, size limit, workspace and team
 * quotas, team storage lock and audit (`workspace.file_saved`) as the browser upload; read-only
 * areas are refused (`read_only`). 200 body: the new {@link workspaceFileEntrySchema} (unchanged
 * content: the current entry, no new revision). 409 {@link workspaceSaveConflictSchema} when the
 * file changed or was deleted meanwhile. The sandbox receives the new content on its next sync.
 */
export const workspaceSaveQuerySchema = z
  .strictObject({
    path: workspacePathSchema,
    /** Absent: create a new file (KOBE-591, accepting a proposed new file); 409 when it exists. */
    base_sha256: sha256HexSchema.optional(),
    /**
     * KOBE-877 (html-iteration HI4): the save commits this `propose_file_edit` proposal (its
     * `proposal_id`), made in the conversation `thread`; the version it records names the
     * proposal's run and summary. Both or neither; a proposal the server cannot verify as the
     * caller's own to this file (expired with its run's events, another member's) is ignored: the
     * save goes through as a plain member save.
     */
    proposal: uuidSchema.optional(),
    thread: uuidSchema.optional(),
  })
  .refine((q) => (q.proposal === undefined) === (q.thread === undefined), {
    message: "proposal and thread come together",
  });
export type WorkspaceSaveQuery = z.infer<typeof workspaceSaveQuerySchema>;

export const workspaceSaveResponseSchema = workspaceFileEntrySchema;

/** The version a conflicting save found: null when the file no longer exists. */
export const workspaceSaveConflictSchema = z.strictObject({
  code: z.literal("version_conflict"),
  message: z.string().max(2000),
  current: z
    .strictObject({
      sha256: sha256HexSchema,
      size_bytes: z.number().int().nonnegative(),
      mtime: timestampSchema,
    })
    .nullable(),
});
export type WorkspaceSaveConflict = z.infer<typeof workspaceSaveConflictSchema>;

// ----------------------------------------------------------------------------- propose_file_edit

/** Most edits one `propose_file_edit` call may list (KOBE-879, html-iteration HI11). */
export const FILE_EDIT_EDITS_MAX = 100;

const noNul = (s: string) => !s.includes("\u0000");

/**
 * One edit of an edit-list proposal (KOBE-879, HI11): `old` must occur exactly once in the text
 * as the edits before it left it; it is replaced by `new` (empty deletes it).
 */
export const fileEditSchema = z.strictObject({
  old: z.string().min(1).refine(noNul, "U+0000"),
  new: z.string().refine(noNul, "U+0000"),
});
export type FileEdit = z.infer<typeof fileEditSchema>;

/**
 * Model-facing input: the whole new `content`, or (KOBE-879, HI11) `edits`, exact and unique
 * replacements, never both. The server applies the edits in order to the proposal's base (the
 * file version the review compares against: the pending proposal it builds on, else the synced
 * copy or the project head's file) and records the whole result, so an edit-list proposal is
 * recorded and reviewed exactly like a whole-content one. All `old` and `new` together are capped
 * like `content`; the result is too.
 */
export const proposeFileEditInputSchema = z
  .strictObject({
    path: z
      .string()
      .min(1)
      .max(FILE_EDIT_PATH_MAX)
      // eslint-disable-next-line no-control-regex
      .refine((p) => !/[\u0000-\u001f\u007f]/u.test(p), "control character in path")
      .refine((p) => !p.split("/").includes(".."), "path traversal"),
    content: z
      .string()
      .refine((s) => utf8ByteLength(s) <= FILE_EDIT_CONTENT_MAX_BYTES, "content too large")
      .refine(noNul, "U+0000")
      .optional(),
    edits: z
      .array(fileEditSchema)
      .min(1)
      .max(FILE_EDIT_EDITS_MAX)
      .refine(
        (edits) =>
          edits.reduce((n, e) => n + utf8ByteLength(e.old) + utf8ByteLength(e.new), 0) <=
          FILE_EDIT_CONTENT_MAX_BYTES,
        "edits too large",
      )
      .optional(),
    /** One line for the member reviewing the diff: what the edit does. */
    summary: z.string().min(1).max(FILE_EDIT_SUMMARY_MAX),
  })
  .refine((i) => (i.content === undefined) !== (i.edits === undefined), {
    message: "exactly one of content and edits",
  });
export type ProposeFileEditInput = z.infer<typeof proposeFileEditInputSchema>;

export const fileEditToolInputSchema = {
  [PROPOSE_FILE_EDIT_TOOL]: proposeFileEditInputSchema,
} as const;

/** Server answer codes; open on the sandbox side (any `^[a-z][a-z0-9_]{0,63}$` decodes). */
export const FILE_EDIT_PROPOSE_ERROR_CODES = [
  "not_allowed",
  "invalid_path",
  "not_found", // no synced file there (not pushed yet, deleted, or agent-internal)
  "read_only", // thread uploads, projects and folders not of this conversation, and what the member can only read
  "project_full", // a new file in a project already holding the most files it can
  "too_large",
  "storage_failed",
  "edit_failed", // KOBE-879: an edit's `old` is missing from the base, or not unique in it
] as const;

export const fileEditProposeErrorSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  message: z.string().max(2000),
});

/** Success answer (frame and kaiju-tools response, flat): nothing was written. */
export const fileEditProposeOkFields = {
  ok: z.literal(true),
  op: z.literal("file_edit_propose"),
  status: z.literal("awaiting_user"),
  /** The proposal's file, relative to `/workspace`. */
  path: workspacePathSchema,
  /**
   * The version the proposal is based on (what Accept must still find): the synced copy, or the
   * project head's file. Absent for a new file (KOBE-591).
   */
  base_sha256: sha256HexSchema.optional(),
} as const;
export const fileEditProposeFailFields = {
  ok: z.literal(false),
  error: fileEditProposeErrorSchema,
} as const;

export const fileEditCallShape = {
  tool: z.literal(PROPOSE_FILE_EDIT_TOOL),
  input: proposeFileEditInputSchema,
} as const;

/** kaiju-tools request (fd 4); member of `kaijuToolsRequestSchema`. */
export const fileEditToolsRequestSchema = z.strictObject({
  id: idSchema,
  op: z.literal("file.edit_propose"),
  tool_call_id: idSchema,
  ...fileEditCallShape,
});
export type FileEditToolsRequest = z.infer<typeof fileEditToolsRequestSchema>;

/**
 * The `file.edit_proposed` event payload: the server's record of the proposal (the web builds its
 * diff from this, never from the tool result the sandbox relays).
 *
 * KOBE-591 (projects-in-conversations PE2/PE3): `proposal_id` names the proposal for Accept
 * (absent on events recorded before it); `base_sha256` is absent for a new file. A proposal for a
 * file of the conversation's project, or of a shared folder attached to the conversation
 * (KOBE-1213; `path` under `projects/<slug>/`), also carries its id as `project_id`
 * and `base_commit_seq` (the project's head when proposed, 0 before the first commit); Accept
 * commits exactly `content` (`POST /v1/projects/{id}/commits/from-proposal`).
 */
const fileEditProposedShape = {
  tool_call_id: idSchema,
  proposal_id: uuidSchema.optional(),
  path: workspacePathSchema,
  base_sha256: sha256HexSchema.optional(),
  project_id: uuidSchema.optional(),
  base_commit_seq: z.number().int().nonnegative().optional(),
  content: z
    .string()
    .refine((s) => utf8ByteLength(s) <= FILE_EDIT_CONTENT_MAX_BYTES, "content too large"),
  summary: z.string().min(1).max(FILE_EDIT_SUMMARY_MAX),
  /**
   * KOBE-878 (html-iteration HI10): the pending proposal of the same conversation this one builds
   * on. The server decides it from the conversation's own events: the newest earlier proposal to
   * the same file in a run of this conversation, with the same base (the file has not changed
   * since, so it was not committed). The review shows this proposal's changes on top of that one,
   * which the web marks "Replaced by a newer proposal". Committing still saves `content` at
   * `base_sha256`.
   */
  based_on_proposal_id: uuidSchema.optional(),
} as const;

const projectFieldsTogether = (p: {
  project_id?: string | undefined;
  base_commit_seq?: number | undefined;
}) => (p.project_id === undefined) === (p.base_commit_seq === undefined);
const PROJECT_FIELDS = "project_id and base_commit_seq come together";

export const fileEditProposedPayloadSchema = z
  .strictObject(fileEditProposedShape)
  .refine(projectFieldsTogether, PROJECT_FIELDS);
export type FileEditProposedPayload = z.infer<typeof fileEditProposedPayloadSchema>;

/** Most proposals one listing answers (newest kept). */
export const FILE_EDIT_PROPOSALS_MAX = 200;
/**
 * Byte budget of one listing (KOBE-943): the newest proposals whose stored payloads (UTF-8 JSON,
 * plus 128 bytes each for the listing's own fields) fit in it; the newest one always. Older ones
 * are left out and counted in `omitted`. At least 15 proposals of the largest size fit.
 */
export const FILE_EDIT_PROPOSALS_MAX_BYTES = 16 * 1024 * 1024;

/**
 * `GET /v1/threads/{id}/file-edit-proposals` (thread owner only; others 404): the thread's
 * `file.edit_proposed` events, oldest first, newest {@link FILE_EDIT_PROPOSALS_MAX}. A run's
 * events are compacted 7 days after it ended (D18), and its proposals with them.
 */
export const fileEditProposalSchema = z
  .strictObject({ ...fileEditProposedShape, run_id: uuidSchema, created_at: timestampSchema })
  .refine(projectFieldsTogether, PROJECT_FIELDS);
export type FileEditProposal = z.infer<typeof fileEditProposalSchema>;

export const fileEditProposalsResponseSchema = z.strictObject({
  proposals: z.array(fileEditProposalSchema).max(FILE_EDIT_PROPOSALS_MAX),
  /**
   * KOBE-943: older proposals (among the newest {@link FILE_EDIT_PROPOSALS_MAX}) left out because
   * they did not fit {@link FILE_EDIT_PROPOSALS_MAX_BYTES}; absent when none were.
   */
  omitted: z.number().int().positive().optional(),
});
export type FileEditProposalsResponse = z.infer<typeof fileEditProposalsResponseSchema>;
