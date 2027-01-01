import { z } from "zod";
import { idSchema, timestampSchema, utf8ByteLength, uuidSchema } from "./common.js";
import {
  projectCommitFailFields,
  projectCommitOkFields,
  projectCommitToolsRequestSchema,
} from "./project-commits.js";
import { sharedFilesOkFields, sharedFilesToolsRequestSchema } from "./shared-file-tools.js";
import { fileShareOkFields, fileShareToolsRequestSchema } from "./files.js";
import {
  memoryPutOkFields,
  memoryReadOkFields,
  memoryShowOkFields,
  memoryToolsRequestSchema,
} from "./memory.js";
import { skillDraftSaveOkFields, skillDraftToolsRequestSchema } from "./skill-draft-tool.js";
import {
  skillDraftAgentOkFields,
  skillDraftAgentToolsRequestSchema,
} from "./skill-draft-agent-tools.js";
import {
  agentDraftAgentOkFields,
  agentDraftAgentToolsRequestSchema,
} from "./agent-draft-agent-tools.js";
import { fileEditProposeOkFields, fileEditToolsRequestSchema } from "./file-editor.js";
import { fileOpenOkFields, fileOpenToolsRequestSchema } from "./file-open.js";
import { notebookRunOkFields, notebookToolsRequestSchema } from "./notebooks.js";
import {
  askCreateToolsRequestSchema,
  askPollToolsRequestSchema,
  askResultFields,
  askWaitingFields,
} from "./ask-user.js";
import {
  editorReadOkFields,
  editorReadToolsRequestSchema,
  editorRunToolsRequestSchema,
} from "./editor-tools.js";

/**
 * Artifacts contract (KOBE-127 = 55a of KOBE-55, spec D25; binding design in docs/ledger/KOBE-55.md).
 * Additive: nothing here changes an existing frame, and an agent without
 * {@link CAPABILITY_ARTIFACTS} never registers the tools.
 *
 * Flow: the model calls `create_artifact` / `update_artifact` (Pi tools of the `kaiju-tools`
 * extension) -> kaiju-policy `policy.check` as for any tool -> once allowed, kaiju-tools sends the
 * call to kaiju-sandbox-agent on the {@link KAIJU_TOOLS_FD} channel -> the agent sends the
 * `artifact.put` frame (frames.ts) and waits for `artifact.result` -> the server stores the
 * content, emits `artifact.created` / `artifact.updated` (events.ts) and answers; the tool result
 * is that answer. The server never trusts the input of `artifact.put` on its own: it must equal
 * the input it allowed for that `tool_call_id` (hash of `canonicalJson`, KOBE-129).
 */

/** `hello.capabilities` entry of an agent that registers the artifact tools and sends `artifact.put`. */
export const CAPABILITY_ARTIFACTS = "artifacts";

export const ARTIFACT_KINDS = ["html", "svg", "markdown", "mermaid", "code", "csv"] as const;
export const artifactKindSchema = z.enum(ARTIFACT_KINDS);
export type ArtifactKind = z.infer<typeof artifactKindSchema>;

/** Largest artifact content (UTF-8 bytes) per create/update. */
export const ARTIFACT_CONTENT_MAX_BYTES = 512 * 1024;
export const ARTIFACT_TITLE_MAX = 200;
/** `language` of a `code` artifact, e.g. `python`, `c++`. */
export const ARTIFACT_LANGUAGE_PATTERN = /^[a-z0-9][a-z0-9+#.-]{0,31}$/;

const content = z.string().refine((s) => utf8ByteLength(s) <= ARTIFACT_CONTENT_MAX_BYTES, {
  message: `content exceeds ${ARTIFACT_CONTENT_MAX_BYTES} bytes`,
});
const title = z.string().min(1).max(ARTIFACT_TITLE_MAX);

/**
 * Tool inputs. The serialized input must also fit `policy.check` (1 MiB); JSON escaping can make
 * 512 KiB of content larger than that, so `kaiju-tools` refuses a call that would not fit with a
 * tool error before sending anything.
 */
export const createArtifactInputSchema = z
  .strictObject({
    kind: artifactKindSchema,
    title,
    content,
    language: z.string().regex(ARTIFACT_LANGUAGE_PATTERN).optional(),
  })
  .refine((v) => v.language === undefined || v.kind === "code", {
    message: "language is only allowed for kind code",
    path: ["language"],
  });
export type CreateArtifactInput = z.infer<typeof createArtifactInputSchema>;

export const updateArtifactInputSchema = z.strictObject({
  artifact_id: uuidSchema,
  content,
  title: title.optional(),
});
export type UpdateArtifactInput = z.infer<typeof updateArtifactInputSchema>;

export const ARTIFACT_TOOLS = ["create_artifact", "update_artifact"] as const;
export type ArtifactToolName = (typeof ARTIFACT_TOOLS)[number];

/** Input schema per tool name (the server's policy input validation uses this, KOBE-129). */
export const artifactToolInputSchema = {
  create_artifact: createArtifactInputSchema,
  update_artifact: updateArtifactInputSchema,
} as const;

/** `{ tool, input }` pairs: the input must match its tool. */
export const artifactCallShape = {
  create: { tool: z.literal("create_artifact"), input: createArtifactInputSchema },
  update: { tool: z.literal("update_artifact"), input: updateArtifactInputSchema },
} as const;

/** Server answer codes. Open on the sandbox side (any `^[a-z][a-z0-9_]{0,63}$` decodes). */
export const ARTIFACT_ERROR_CODES = [
  "not_allowed",
  "not_found",
  "invalid_input",
  "too_large",
  "storage_failed",
  /** KOBE-875 (HI2): `create_artifact` with empty or placeholder content. */
  "content_required",
  /** KOBE-875 (HI2): an html/markdown artifact equal to a workspace file the run wrote. */
  "use_file",
] as const;
const errorCode = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);
export const artifactErrorSchema = z.strictObject({
  code: errorCode,
  message: z.string().max(2000),
});
export type ArtifactError = z.infer<typeof artifactErrorSchema>;

/** Result fields shared by the `artifact.result` frame and the kaiju-tools response. */
export const artifactOkFields = {
  ok: z.literal(true),
  artifact_id: uuidSchema,
  version: z.number().int().positive(),
} as const;
export const artifactFailFields = { ok: z.literal(false), error: artifactErrorSchema } as const;

// ----------------------------------------------------------------------------- kaiju-tools channel

/**
 * File descriptor of the kaiju-tools channel (D13): inherited by the Pi process like the policy
 * channel, JSON lines with the same framing and fail-closed rules (a closed or silent channel is a
 * tool error, never a retry elsewhere). 30 s timeout per request ({@link KAIJU_TOOLS_TIMEOUT_MS}).
 * Later ops get their own `op`: `file.share` (files.ts, KOBE-147); `remember` is not defined yet.
 */
export const KAIJU_TOOLS_FD = 4;
export const KAIJU_TOOLS_TIMEOUT_MS = 30_000;

export const kaijuToolsRequestSchema = z.union([
  z.strictObject({
    id: idSchema,
    op: z.literal("artifact.put"),
    tool_call_id: idSchema,
    ...artifactCallShape.create,
  }),
  z.strictObject({
    id: idSchema,
    op: z.literal("artifact.put"),
    tool_call_id: idSchema,
    ...artifactCallShape.update,
  }),
  fileShareToolsRequestSchema, // KOBE-147 (files.ts)
  projectCommitToolsRequestSchema, // KOBE-576 (project-commits.ts)
  ...sharedFilesToolsRequestSchema.options, // KOBE-1211 (shared-file-tools.ts)
  memoryToolsRequestSchema, // KOBE-157 (memory.ts)
  skillDraftToolsRequestSchema, // KOBE-442 (skill-draft-tool.ts)
  ...skillDraftAgentToolsRequestSchema.options, // KOBE-962 (skill-draft-agent-tools.ts)
  ...agentDraftAgentToolsRequestSchema.options, // KOBE-1034 (agent-draft-agent-tools.ts)
  fileEditToolsRequestSchema, // KOBE-462 (file-editor.ts)
  fileOpenToolsRequestSchema, // KOBE-484 (file-open.ts)
  notebookToolsRequestSchema, // KOBE-464 (notebooks.ts)
  editorRunToolsRequestSchema, // KOBE-848 (editor-tools.ts)
  editorReadToolsRequestSchema, // KOBE-848
  askCreateToolsRequestSchema, // KOBE-1170 (ask-user.ts)
  askPollToolsRequestSchema, // KOBE-1170
]);
export type KaijuToolsRequest = z.infer<typeof kaijuToolsRequestSchema>;

export const kaijuToolsResponseSchema = z.union([
  z.strictObject({ id: idSchema, ...artifactOkFields }),
  z.strictObject({ id: idSchema, ...fileShareOkFields }), // KOBE-147 (files.ts)
  z.strictObject({ id: idSchema, ...projectCommitOkFields }), // KOBE-576 (project-commits.ts)
  z.strictObject({ id: idSchema, ...projectCommitFailFields }),
  z.strictObject({ id: idSchema, ...sharedFilesOkFields }), // KOBE-1211 (shared-file-tools.ts)
  z.strictObject({ id: idSchema, ...memoryPutOkFields }), // KOBE-157 (memory.ts)
  z.strictObject({ id: idSchema, ...memoryReadOkFields }), // KOBE-157
  z.strictObject({ id: idSchema, ...memoryShowOkFields }), // KOBE-399
  z.strictObject({ id: idSchema, ...skillDraftSaveOkFields }), // KOBE-442 (skill-draft-tool.ts)
  z.strictObject({ id: idSchema, ...skillDraftAgentOkFields }), // KOBE-962
  z.strictObject({ id: idSchema, ...agentDraftAgentOkFields }), // KOBE-1034
  z.strictObject({ id: idSchema, ...fileEditProposeOkFields }), // KOBE-462 (file-editor.ts)
  z.strictObject({ id: idSchema, ...fileOpenOkFields }), // KOBE-484 (file-open.ts)
  z.strictObject({ id: idSchema, ...notebookRunOkFields }), // KOBE-464 (notebooks.ts)
  z.strictObject({ id: idSchema, ...editorReadOkFields }), // KOBE-848 (editor-tools.ts)
  z.strictObject({ id: idSchema, ...askWaitingFields }), // KOBE-1170 (ask-user.ts)
  z.strictObject({ id: idSchema, ...askResultFields }), // KOBE-1170
  z.strictObject({ id: idSchema, ...artifactFailFields }),
]);
export type KaijuToolsResponse = z.infer<typeof kaijuToolsResponseSchema>;

// ----------------------------------------------------------------------------- REST (/v1/artifacts)

/** `GET /v1/artifacts?thread_id=` -> `{ artifacts: ArtifactSummary[] }`. */
export const artifactSummarySchema = z.strictObject({
  id: uuidSchema,
  thread_id: uuidSchema,
  kind: artifactKindSchema,
  title: z.string().min(1).max(ARTIFACT_TITLE_MAX),
  language: z.string().regex(ARTIFACT_LANGUAGE_PATTERN).nullable(),
  current_version: z.number().int().positive(),
  created_at: timestampSchema,
  updated_at: timestampSchema,
});
export type ArtifactSummary = z.infer<typeof artifactSummarySchema>;

export const artifactListResponseSchema = z.strictObject({
  artifacts: z.array(artifactSummarySchema),
});
export type ArtifactListResponse = z.infer<typeof artifactListResponseSchema>;

export const artifactVersionInfoSchema = z.strictObject({
  version: z.number().int().positive(),
  size_bytes: z.number().int().nonnegative(),
  created_at: timestampSchema,
});
export type ArtifactVersionInfo = z.infer<typeof artifactVersionInfoSchema>;

/** `GET /v1/artifacts/:id`. */
export const artifactDetailSchema = artifactSummarySchema.extend({
  versions: z.array(artifactVersionInfoSchema),
});
export type ArtifactDetail = z.infer<typeof artifactDetailSchema>;

// ------------------------------------------------------------------ Edit as file (KOBE-485)

/**
 * Kinds shown in the file editor's UI (read-only Rendered/Raw) that a thread's owner may copy into
 * their workspace with Edit as file. HTML, SVG and Mermaid keep their own viewers.
 */
export const ARTIFACT_TEXT_KINDS = [
  "markdown",
  "code",
  "csv",
] as const satisfies readonly ArtifactKind[];

export function isArtifactTextKind(kind: ArtifactKind | string): boolean {
  return (ARTIFACT_TEXT_KINDS as readonly string[]).includes(kind);
}

/** The workspace folder Edit as file copies into: `artifacts/<slug>.<ext>`. */
export const ARTIFACT_FILE_FOLDER = "artifacts";

/** File extension of a code artifact's `language`; anything else is `txt`. */
const LANGUAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  python: "py",
  javascript: "js",
  typescript: "ts",
  tsx: "tsx",
  jsx: "jsx",
  json: "json",
  yaml: "yaml",
  toml: "toml",
  xml: "xml",
  markdown: "md",
  csv: "csv",
  tsv: "tsv",
  text: "txt",
  bash: "sh",
  shell: "sh",
  sh: "sh",
  sql: "sql",
  css: "css",
  html: "html",
  rust: "rs",
  go: "go",
  java: "java",
  c: "c",
  "c++": "cpp",
  "c#": "cs",
  ruby: "rb",
  php: "php",
  r: "r",
};

/** `title` as a safe ASCII file stem (download names, exports, Edit as file, Add to project). */
export function artifactFileStem(title: string): string {
  const s = title
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return s === "" ? "artifact" : s;
}

/**
 * The media type an artifact's content is stored as when it becomes a file (Add to project,
 * KOBE-585): from its kind, and for code from its language's extension; plain text otherwise.
 */
export function artifactMimeType(kind: ArtifactKind | string, language: string | null): string {
  switch (kind) {
    case "html":
      return "text/html";
    case "svg":
      return "image/svg+xml";
    case "markdown":
      return "text/markdown";
    case "csv":
      return "text/csv";
    default:
      return artifactFileExtension(kind, language) === "json" ? "application/json" : "text/plain";
  }
}

/** File extension of an artifact (downloads, exports and Edit as file). */
export function artifactFileExtension(
  kind: ArtifactKind | string,
  language: string | null,
): string {
  switch (kind) {
    case "html":
      return "html";
    case "svg":
      return "svg";
    case "markdown":
      return "md";
    case "mermaid":
      return "mmd";
    case "csv":
      return "csv";
    default:
      return (language !== null && LANGUAGE_EXTENSIONS[language]) || "txt";
  }
}
