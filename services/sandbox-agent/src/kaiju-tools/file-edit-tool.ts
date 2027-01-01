import { frameSizeProblem } from "./frame-size.js";
import {
  FILE_EDIT_CONTENT_MAX_BYTES,
  FILE_EDIT_EDITS_MAX,
  FILE_EDIT_SUMMARY_MAX,
  OP_FILE_EDIT_PROPOSE,
  SHARE_PATH_MAX,
  TOOL_PROPOSE_FILE_EDIT,
  type ToolsResponse,
} from "./protocol.js";
import {
  ToolFailure,
  type ToolDefinitionLike,
  type ToolResultLike,
  type ToolsTransport,
} from "./tools.js";

const KEYS = new Set(["path", "content", "edits", "summary"]);
const EDIT_KEYS = new Set(["old", "new"]);

const PARAMETERS = {
  type: "object",
  additionalProperties: false,
  required: ["path", "summary"],
  properties: {
    path: {
      type: "string",
      minLength: 1,
      maxLength: SHARE_PATH_MAX,
      description: "The file to change: a path under /workspace (absolute, or relative to it).",
    },
    content: {
      type: "string",
      description: `The file's whole new content (not a patch), at most ${FILE_EDIT_CONTENT_MAX_BYTES} bytes. Give content or edits, not both.`,
    },
    edits: {
      type: "array",
      minItems: 1,
      maxItems: FILE_EDIT_EDITS_MAX,
      description: `Instead of content: exact replacements, applied in order to the file's current content (or to your pending proposal for it). Each old must occur exactly once in the text as the edits before it left it; copy it exactly, with enough surrounding text to be unique. All old and new together at most ${FILE_EDIT_CONTENT_MAX_BYTES} bytes. A missing or repeated match fails the call, naming the edit; nothing is proposed.`,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["old", "new"],
        properties: {
          old: {
            type: "string",
            minLength: 1,
            description: "Text to replace, exactly as in the file.",
          },
          new: { type: "string", description: "Its replacement (empty deletes it)." },
        },
      },
    },
    summary: {
      type: "string",
      minLength: 1,
      maxLength: FILE_EDIT_SUMMARY_MAX,
      description: "One line for the user reviewing the change: what it does.",
    },
  },
};

const NEXT =
  "Nothing was written: the user sees your proposal as a diff, and accepts or rejects it. Do not change the file yourself, and do not save it with save_shared_files; tell the user what you proposed.";

/**
 * `propose_file_edit` (KOBE-462): registered only for an agent that announced `file_edits`. The
 * model proposes a whole new content for a workspace file, or (KOBE-879) edits the server applies
 * to its current content; the server records the whole result for the user's review and writes
 * nothing. The user commits accepted changes in the web.
 */
export function proposeFileEditTool(transport: ToolsTransport): ToolDefinitionLike {
  return {
    name: TOOL_PROPOSE_FILE_EDIT,
    label: "Propose file edit",
    description:
      "Propose a new content for a file for the user to review as a diff, as the whole content or as edits (exact replacements the server applies to the current content): one of the user's own files in /workspace, or a file under /workspace/projects/<slug>/ of this conversation's project or of a shared folder attached to it, when the user can change it (accepting saves it there for everyone). A new file may be proposed too. It writes nothing and does not wait: the user accepts or rejects it later. Other projects and folders, and thread uploads, are read-only. Returns the proposal, awaiting the user.",
    promptSnippet: "Propose changes to a workspace file for the user to review and commit",
    promptGuidelines: [
      "When the user has a workspace file open (the viewed-file section) and asks you to change it, use propose_file_edit (with the whole new content, or edits for a small change) instead of changing that file with write, edit, bash or save_shared_files; the user reviews the change and accepts it.",
      "In a shared folder, or a project that saves directly, use propose_file_edit for one text file the user has open or wants to review as a diff first, and save_shared_files for several files, files that are not text, or finished results. Never use both for the same change.",
      "Propose one file per call, based on its current content; after the user accepts, propose further changes against the new content.",
      "For a small change to a large file, send edits ([{old, new}], each old copied exactly and unique in the file) instead of the whole content; the user reviews the same diff. Use content for a new file or a rewrite.",
    ],
    parameters: PARAMETERS,
    execute: (toolCallId, params) => propose(transport, toolCallId, params),
  };
}

const CONTROL = /[\u0000-\u001f\u007f]/u; // eslint-disable-line no-control-regex

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function validEdit(edit: unknown): boolean {
  if (!isRecord(edit) || !Object.keys(edit).every((key) => EDIT_KEYS.has(key))) return false;
  const { old, new: replacement } = edit;
  return (
    typeof old === "string" &&
    old.length > 0 &&
    !old.includes("\u0000") &&
    typeof replacement === "string" &&
    !replacement.includes("\u0000")
  );
}

/** Exactly one of `content` and `edits` (KOBE-879), each within the protocol's limits. */
function validBody(content: unknown, edits: unknown): boolean {
  if ((content === undefined) === (edits === undefined)) return false;
  if (content !== undefined) {
    return (
      typeof content === "string" &&
      !content.includes("\u0000") &&
      Buffer.byteLength(content) <= FILE_EDIT_CONTENT_MAX_BYTES
    );
  }
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > FILE_EDIT_EDITS_MAX) {
    return false;
  }
  if (!edits.every(validEdit)) return false;
  const bytes = (edits as { old: string; new: string }[]).reduce(
    (n, e) => n + Buffer.byteLength(e.old) + Buffer.byteLength(e.new),
    0,
  );
  return bytes <= FILE_EDIT_CONTENT_MAX_BYTES;
}

function validInput(input: Record<string, unknown>): boolean {
  const { path, content, edits, summary } = input;
  return (
    Object.keys(input).every((key) => KEYS.has(key)) &&
    typeof path === "string" &&
    path.length > 0 &&
    path.length <= SHARE_PATH_MAX &&
    !CONTROL.test(path) &&
    !path.split("/").includes("..") &&
    validBody(content, edits) &&
    typeof summary === "string" &&
    summary.length > 0 &&
    summary.length <= FILE_EDIT_SUMMARY_MAX
  );
}

async function propose(
  transport: ToolsTransport,
  toolCallId: string,
  params: unknown,
): Promise<ToolResultLike> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new ToolFailure("invalid input");
  }
  const input = params as Record<string, unknown>;
  if (!validInput(input)) {
    throw new ToolFailure(
      `invalid input: expected { path, summary } with exactly one of content (at most ${FILE_EDIT_CONTENT_MAX_BYTES} bytes, no NUL) or edits (1 to ${FILE_EDIT_EDITS_MAX} of { old, new }, old non-empty, at most ${FILE_EDIT_CONTENT_MAX_BYTES} bytes together)`,
    );
  }
  const problem = frameSizeProblem(toolCallId, TOOL_PROPOSE_FILE_EDIT, input);
  if (problem !== undefined) throw new ToolFailure(problem);
  const outcome = await transport.request({
    op: OP_FILE_EDIT_PROPOSE,
    tool_call_id: toolCallId,
    tool: TOOL_PROPOSE_FILE_EDIT,
    input,
  });
  if (!outcome.ok) throw new ToolFailure(`${outcome.error.code}: ${outcome.error.message}`);
  if (!("op" in outcome) || outcome.op !== "file_edit_propose") {
    throw new ToolFailure("unexpected answer to propose_file_edit");
  }
  const record = {
    status: outcome.status,
    path: outcome.path,
    ...(outcome.base_sha256 === undefined ? {} : { base_sha256: outcome.base_sha256 }),
  };
  return {
    content: [{ type: "text", text: JSON.stringify({ ...record, next: NEXT }) }],
    details: { ...record },
  };
}

const HEX64 = /^[0-9a-f]{64}$/;

/** A `propose_file_edit` answer, or undefined when it is malformed (fail closed). */
export function parseFileEditReply(value: Record<string, unknown>): ToolsResponse | undefined {
  const { status, path, base_sha256: base } = value;
  if (status !== "awaiting_user" || typeof path !== "string" || path === "") return undefined;
  // A new file has no base (KOBE-591); a base that is there must be a SHA-256.
  if (base !== undefined && (typeof base !== "string" || !HEX64.test(base))) return undefined;
  return {
    id: value.id as string,
    ok: true,
    op: "file_edit_propose",
    status,
    path,
    ...(base === undefined ? {} : { base_sha256: base }),
  };
}
