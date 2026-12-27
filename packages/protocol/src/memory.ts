import { z } from "zod";
import { idSchema, timestampSchema, utf8ByteLength, uuidSchema } from "./common.js";
import { semanticMemoryStatusSchema } from "./semantic-memory/fields.js";
import {
  runSemanticMemoryItemSchema,
  runSemanticMemorySchema,
} from "./semantic-memory/run-context.js";

/**
 * File memory contract (KOBE-153 = 56a of KOBE-56, spec D24). Additive: an agent without
 * {@link CAPABILITY_MEMORY} never registers the tools; an old `run.start` has no `memory` field.
 *
 * Scopes: `user` = personal, one store per (user, team); `project` = shared by the project's
 * members. Each scope is a small tree of markdown files with one index, `MEMORY.md`
 * (~{@link MEMORY_INDEX_MAX_LINES} lines).
 *
 * Reaching a run: the server puts the effective indexes in `run.start.memory`
 * ({@link runMemoryContextSchema}); kaiju-sandbox-agent appends them to the system prompt of every
 * turn of that run. Topic files are never preloaded: the model reads them with `recall`.
 *
 * Writes: `remember` -> kaiju-policy `policy.check` -> kaiju-tools `memory.put` (kaiju-tools channel,
 * artifacts.ts) -> `memory.put` frame -> server. A `user` write is applied at once and emits
 * `memory.updated`, whose payload is enough for Undo ({@link undoMemoryAction}). A `project` write
 * is held for approval (the answer is `status: "pending_approval"`; the approval is the normal
 * HMAC-signed one over run_id, tool_call_id and canonical input) and applied, with
 * `memory.updated`, only once approved. `recall` is a read (`memory.read`), never needs approval;
 * `show_memory_item` (`memory.show`, KOBE-399) is a read too.
 *
 * Switches (D24): booleans {@link memorySettingsSchema} `memory_enabled` and
 * `project_memory_enabled`, kept per team (team admins) and site-wide (site admins). The
 * effective value is the AND of both levels (`project_memory_enabled` also needs `memory_enabled`).
 * Disabled: the scope is absent from `run.start.memory.scopes`, its index is not sent, and the
 * server answers `memory.put` / `memory.read` for it with error `memory_disabled`.
 */

/** `hello.capabilities` entry of an agent that registers `remember` / `recall`. */
export const CAPABILITY_MEMORY = "memory";

export const MEMORY_SCOPES = ["user", "project"] as const;
export const memoryScopeSchema = z.enum(MEMORY_SCOPES);
export type MemoryScope = z.infer<typeof memoryScopeSchema>;

export const MEMORY_INDEX_FILE = "MEMORY.md";
/** The index is always loaded, so it is bounded; topic files only by {@link MEMORY_FILE_MAX_BYTES}. */
export const MEMORY_INDEX_MAX_LINES = 200;
/** Cap (UTF-8 bytes) of any one memory file, index included. */
export const MEMORY_FILE_MAX_BYTES = 64 * 1024;
export const MEMORY_PATH_MAX = 200;
export const MEMORY_PATH_MAX_DEPTH = 4;
export const MEMORY_QUERY_MAX = 500;
/** Most files a `recall` answer lists. */
export const MEMORY_RECALL_MAX_FILES = 20;
/** Most saved memories (semantic items) a `recall({ query })` answer carries (KOBE-399, A7: @8). */
export const MEMORY_RECALL_MAX_ITEMS = 8;

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * Relative, `/`-separated, 1-4 segments of `[A-Za-z0-9._-]` not starting with a dot, no `..`
 * anywhere, ends in `.md`, at most 200 chars. No traversal is possible by construction.
 */
export const memoryPathSchema = z
  .string()
  .max(MEMORY_PATH_MAX)
  .refine(
    (p) => {
      if (!p.endsWith(".md")) return false;
      const parts = p.split("/");
      return (
        parts.length <= MEMORY_PATH_MAX_DEPTH &&
        parts.every((s) => SEGMENT.test(s) && !s.includes("..")) &&
        p.length > ".md".length
      );
    },
    { message: "invalid memory path" },
  );

const lineCount = (s: string): number => (s === "" ? 0 : s.replace(/\n$/, "").split("\n").length);

const memoryContent = z.string().refine((s) => utf8ByteLength(s) <= MEMORY_FILE_MAX_BYTES, {
  message: `content exceeds ${MEMORY_FILE_MAX_BYTES} bytes`,
});

export const MEMORY_WRITE_MODES = ["replace", "append"] as const;
export const memoryWriteModeSchema = z.enum(MEMORY_WRITE_MODES);
export type MemoryWriteMode = z.infer<typeof memoryWriteModeSchema>;

/**
 * Tool inputs. `mode` defaults to `replace` when absent. For `append` on `MEMORY.md` the server
 * checks the resulting line count (the schema can only check what it is given).
 */
export const rememberInputSchema = z
  .strictObject({
    scope: memoryScopeSchema,
    path: memoryPathSchema,
    content: memoryContent,
    mode: memoryWriteModeSchema.optional(),
  })
  .refine((v) => v.path !== MEMORY_INDEX_FILE || lineCount(v.content) <= MEMORY_INDEX_MAX_LINES, {
    message: `${MEMORY_INDEX_FILE} exceeds ${MEMORY_INDEX_MAX_LINES} lines`,
    path: ["content"],
  });
export type RememberInput = z.infer<typeof rememberInputSchema>;

/**
 * `{ scope, path }` reads one file; `{ query, scope? }` searches (index lines and topic files,
 * case-insensitive substring); `{ scope? }` or `{}` lists the file paths.
 */
export const recallInputSchema = z
  .strictObject({
    scope: memoryScopeSchema.optional(),
    path: memoryPathSchema.optional(),
    query: z.string().min(1).max(MEMORY_QUERY_MAX).optional(),
  })
  .refine((v) => v.path === undefined || v.scope !== undefined, {
    message: "path needs scope",
    path: ["scope"],
  })
  .refine((v) => v.path === undefined || v.query === undefined, {
    message: "give path or query, not both",
    path: ["query"],
  });
export type RecallInput = z.infer<typeof recallInputSchema>;

/**
 * `show_memory_item({ id })` (KOBE-399, SM26): read-only. The server answers only for an item id
 * this run was given (`run.start.memory.semantic`, its run records) or that an earlier `recall`
 * answer of the run returned; anything else is `not_found`. The web shows an "Open in Memory"
 * chip under a call that succeeded, linking to the item where archive and Undo live.
 */
export const SHOW_MEMORY_ITEM_TOOL = "show_memory_item";
export const showMemoryItemInputSchema = z.strictObject({ id: uuidSchema });
export type ShowMemoryItemInput = z.infer<typeof showMemoryItemInputSchema>;

/** Denied together when an agent version's memory setting is `off` (KOBE-646). */
export const MEMORY_TOOLS = ["remember", "recall", SHOW_MEMORY_ITEM_TOOL] as const;
export type MemoryToolName = (typeof MEMORY_TOOLS)[number];
export const memoryToolInputSchema = {
  remember: rememberInputSchema,
  recall: recallInputSchema,
  show_memory_item: showMemoryItemInputSchema,
} as const;

// ----------------------------------------------------------------------------- results

/** Open on the sandbox side. Known: {@link MEMORY_ERROR_CODES}. */
export const MEMORY_ERROR_CODES = [
  "memory_disabled",
  "not_allowed",
  "not_found",
  "invalid_input",
  "too_large",
  "index_full",
  "storage_failed",
] as const;
const errorCode = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export const memoryErrorSchema = z.strictObject({ code: errorCode, message: z.string().max(2000) });
export type MemoryError = z.infer<typeof memoryErrorSchema>;

/** `applied` = stored (user scope); `pending_approval` = held until approved (project scope). */
export const memoryPutOkFields = {
  ok: z.literal(true),
  op: z.literal("put"),
  status: z.enum(["applied", "pending_approval"]),
  scope: memoryScopeSchema,
  path: memoryPathSchema,
  version: z.number().int().positive().optional(),
  previous_version: z.number().int().positive().optional(),
} as const;

export const memoryReadFileSchema = z.strictObject({
  scope: memoryScopeSchema,
  path: memoryPathSchema,
  /** Absent in a listing. */
  content: z.string().optional(),
  version: z.number().int().positive(),
});
export const memoryReadOkFields = {
  ok: z.literal(true),
  op: z.literal("read"),
  files: z.array(memoryReadFileSchema).max(MEMORY_RECALL_MAX_FILES),
  /** More matches than {@link MEMORY_RECALL_MAX_FILES}. */
  truncated: z.boolean(),
  /**
   * KOBE-399: saved memories (active semantic items of the scopes enabled for this run) matching a
   * `recall({ query })` without `scope`, best first, shown before the Notes files. Absent when none
   * matched, for path reads, listings, a `scope`d query, an old server, and runs whose agent
   * version's memory setting is `notes_only` or `off`. Read-only: the agent never writes items.
   */
  items: z.array(runSemanticMemoryItemSchema).max(MEMORY_RECALL_MAX_ITEMS).optional(),
} as const;
/** `show_memory_item`'s answer: the item as saved now, with its status (it may be archived). */
export const memoryShownItemSchema = runSemanticMemoryItemSchema.extend({
  status: semanticMemoryStatusSchema,
});
export type MemoryShownItem = z.infer<typeof memoryShownItemSchema>;
export const memoryShowOkFields = {
  ok: z.literal(true),
  op: z.literal("show"),
  item: memoryShownItemSchema,
} as const;
export const memoryFailFields = { ok: z.literal(false), error: memoryErrorSchema } as const;

// ----------------------------------------------------------------------------- kaiju-tools channel

/** Requests on the kaiju-tools channel (KAIJU_TOOLS_FD); dispatch on `op`. */
export const memoryToolsRequestSchema = z.union([
  z.strictObject({
    id: idSchema,
    op: z.literal("memory.put"),
    tool_call_id: idSchema,
    input: rememberInputSchema,
  }),
  z.strictObject({
    id: idSchema,
    op: z.literal("memory.read"),
    tool_call_id: idSchema,
    input: recallInputSchema,
  }),
  z.strictObject({
    id: idSchema,
    op: z.literal("memory.show"),
    tool_call_id: idSchema,
    input: showMemoryItemInputSchema,
  }),
]);
export type MemoryToolsRequest = z.infer<typeof memoryToolsRequestSchema>;

export const memoryToolsResponseSchema = z.union([
  z.strictObject({ id: idSchema, ...memoryPutOkFields }),
  z.strictObject({ id: idSchema, ...memoryReadOkFields }),
  z.strictObject({ id: idSchema, ...memoryShowOkFields }),
  z.strictObject({ id: idSchema, ...memoryFailFields }),
]);
export type MemoryToolsResponse = z.infer<typeof memoryToolsResponseSchema>;

// ----------------------------------------------------------------------------- run.start context

export const memoryIndexSchema = z.strictObject({
  scope: memoryScopeSchema,
  /** `MEMORY.md` as stored, cut to {@link MEMORY_INDEX_MAX_LINES} lines; empty when none yet. */
  content: z.string().refine((s) => utf8ByteLength(s) <= MEMORY_FILE_MAX_BYTES),
  /** 0 = no index yet. */
  version: z.number().int().nonnegative(),
  truncated: z.boolean(),
  /**
   * Who wrote the current version (KOBE-157): `agent` (project: only after a member approved it) or
   * `person` (panel edit). Absent: unknown. Shown to the model as provenance of the untrusted text.
   */
  written_by: z.enum(["agent", "person"]).optional(),
});
export type MemoryIndex = z.infer<typeof memoryIndexSchema>;

/**
 * `run.start.memory`: absent = memory unknown to the server (old server) or off. `scopes` = the
 * scopes enabled for this run (tools of a scope not listed are refused); `indexes` has at most one
 * entry per enabled scope. Sent only to agents whose hello lists {@link CAPABILITY_MEMORY}.
 */
export const runMemoryContextSchema = z.strictObject({
  scopes: z.array(memoryScopeSchema).max(MEMORY_SCOPES.length),
  indexes: z.array(memoryIndexSchema).max(MEMORY_SCOPES.length),
  /**
   * Semantic memory items for this run (KOBE-377, semantic-memory/run-context.ts). Additive:
   * absent from older servers and sent only to agents whose hello also lists
   * `CAPABILITY_SEMANTIC_MEMORY`. With Notes off, `scopes` and `indexes` are empty.
   */
  semantic: runSemanticMemorySchema.optional(),
});
export type RunMemoryContext = z.infer<typeof runMemoryContextSchema>;

// ----------------------------------------------------------------------------- Undo

/**
 * What the Undo button does for a `memory.updated` event: restore `previous_version` (a new
 * version with the old content, history is kept), or delete the doc when the write created it.
 * `memory.updated` carries everything needed (doc id, scope, path, previous_version).
 */
export function undoMemoryAction(e: {
  version: number;
  previous_version?: number | undefined;
}): { action: "restore"; version: number } | { action: "delete" } {
  return e.previous_version === undefined
    ? { action: "delete" }
    : { action: "restore", version: e.previous_version };
}

// ----------------------------------------------------------------------------- REST (/v1/memory)

/**
 * Panel API; `scope=user|project` plus, for `project`, `project_id` as query. Personal memory
 * is always the caller's own (user, team).
 * - `GET    /v1/memory?scope=` -> {@link memoryListResponseSchema}
 * - `GET    /v1/memory/search?q=` -> {@link memorySearchResponseSchema} (KOBE-1059)
 * - `GET    /v1/memory/:id` -> {@link memoryDocDetailSchema}
 * - `PUT    /v1/memory` body {@link memoryPutRequestSchema} -> detail (panel edits apply at once,
 *   also for `project`: a human edit is not an agent write)
 * - `DELETE /v1/memory/:id` -> 204
 * - `POST   /v1/memory/:id/restore` body {@link memoryRestoreRequestSchema} -> detail (Undo)
 * - `GET/PUT /v1/memory/settings?level=team|site` -> since KOBE-381 a wider, server-defined shape
 *   (every v1.3 switch, the learning model, Site memory settings; `services/server/src/memory/
 *   settings-wire.ts`) of which {@link memorySettingsSchema}'s two keys are a subset: PUT still
 *   accepts that schema; parse responses leniently, not with it.
 */
export const memoryDocSummarySchema = z.strictObject({
  id: uuidSchema,
  scope: memoryScopeSchema,
  path: memoryPathSchema,
  current_version: z.number().int().positive(),
  size_bytes: z.number().int().nonnegative(),
  updated_at: timestampSchema,
  updated_by: uuidSchema.nullable(),
});
export type MemoryDocSummary = z.infer<typeof memoryDocSummarySchema>;

export const memoryListResponseSchema = z.strictObject({ docs: z.array(memoryDocSummarySchema) });
export type MemoryListResponse = z.infer<typeof memoryListResponseSchema>;

/** Most notes one `GET /v1/memory/search` answers (KOBE-1059, MN-9: the command palette). */
export const MEMORY_SEARCH_MAX_RESULTS = 20;
/** Longest search; a note path is at most {@link MEMORY_PATH_MAX} characters anyway. */
export const MEMORY_SEARCH_QUERY_MAX = 100;

/**
 * `GET /v1/memory/search?q=&limit=` (KOBE-1059, spec memory-notes-view MN-9): the caller's own
 * personal notes and the notes of the active Workspace's projects they may read whose path
 * contains `q` (case-insensitive, 1-{@link MEMORY_SEARCH_QUERY_MAX} characters, no control
 * characters), file names starting with `q` first, then newest. A scope whose switches are off is
 * left out; both off answers 403 `memory_disabled`. Rate-limited together with the workspace file
 * search (429 `rate_limited`). `limit` defaults to and is capped at
 * {@link MEMORY_SEARCH_MAX_RESULTS}. Paths and names only, never content.
 */
export const memorySearchQuerySchema = z.strictObject({
  q: z
    .string()
    .min(1)
    .max(MEMORY_SEARCH_QUERY_MAX)
    // eslint-disable-next-line no-control-regex
    .refine((s) => !/[\u0000-\u001f\u007f]/u.test(s), "control character"),
  limit: z
    .string()
    .regex(/^[1-9][0-9]?$/u)
    .transform(Number)
    .pipe(z.number().int().min(1).max(MEMORY_SEARCH_MAX_RESULTS))
    .optional(),
});

export const memorySearchHitSchema = z.strictObject({
  id: uuidSchema,
  scope: memoryScopeSchema,
  path: memoryPathSchema,
  /** Where the note lives: the project's name for a project note; null for a personal note. */
  title: z.string().max(1000).nullable(),
});
export type MemorySearchHit = z.infer<typeof memorySearchHitSchema>;

export const memorySearchResponseSchema = z.strictObject({
  notes: z.array(memorySearchHitSchema).max(MEMORY_SEARCH_MAX_RESULTS),
});
export type MemorySearchResponse = z.infer<typeof memorySearchResponseSchema>;

export const memoryVersionInfoSchema = z.strictObject({
  version: z.number().int().positive(),
  size_bytes: z.number().int().nonnegative(),
  created_at: timestampSchema,
  source: z.enum(["agent", "panel", "restore", "approval"]),
});
export type MemoryVersionInfo = z.infer<typeof memoryVersionInfoSchema>;

export const memoryDocDetailSchema = memoryDocSummarySchema.extend({
  /** A project doc's project (what a save of it sends as `project_id`); null for personal. */
  project_id: uuidSchema.nullable(),
  /** The caller may change it (own personal doc, or project editor/owner/team admin): KOBE-1055. */
  can_edit: z.boolean(),
  content: z.string(),
  versions: z.array(memoryVersionInfoSchema),
});
export type MemoryDocDetail = z.infer<typeof memoryDocDetailSchema>;

export const memoryPutRequestSchema = z.strictObject({
  scope: memoryScopeSchema,
  path: memoryPathSchema,
  content: memoryContent,
  /** Optimistic concurrency: refused with 409 when the doc moved on. */
  expected_version: z.number().int().nonnegative().optional(),
});
export type MemoryPutRequest = z.infer<typeof memoryPutRequestSchema>;

export const memoryRestoreRequestSchema = z.strictObject({ version: z.number().int().positive() });
export type MemoryRestoreRequest = z.infer<typeof memoryRestoreRequestSchema>;

/**
 * The two D24 switches; absent key = leave unchanged on PUT, default `true` when never set. Since
 * KOBE-381 GET answers carry more keys (see the route list above), so this strict schema is for
 * PUT bodies only.
 */
export const memorySettingsSchema = z.strictObject({
  memory_enabled: z.boolean().optional(),
  project_memory_enabled: z.boolean().optional(),
});
export type MemorySettings = z.infer<typeof memorySettingsSchema>;
