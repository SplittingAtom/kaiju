import { frameSizeProblem } from "./frame-size.js";
import {
  OP_SHARED_FILES,
  SHARED_FILES_CALL_MAX_BYTES,
  SHARED_FILES_MESSAGE_MAX,
  SHARED_FILES_PER_CALL_MAX,
  SHARED_FILES_TIMEOUT_MS,
  TOOL_DELETE_SHARED_FILES,
  TOOL_SAVE_SHARED_FILES,
  type SharedFilesOutcome,
  type ToolsResponse,
} from "./protocol.js";
import {
  ToolFailure,
  type ToolDefinitionLike,
  type ToolResultLike,
  type ToolsTransport,
} from "./tools.js";

/**
 * `save_shared_files` and `delete_shared_files` (KOBE-1211, Shared Folders SV4, AP1, AP5). Registered
 * with the `shared_file_tools` capability and listed only in runs with a place to save to
 * (memory-hooks.ts). The server decides everything: where the run may save, whether each file is
 * still the version named, and the person's approval, which a call waits for unless a rule allows the save (KOBE-1212).
 */
const FOLDER = {
  type: "string",
  maxLength: 200,
  description:
    "The folder as it is listed in your instructions: /workspace/projects/<folder>, without a slash at the end.",
};
const MESSAGE = {
  type: "string",
  minLength: 1,
  maxLength: SHARED_FILES_MESSAGE_MAX,
  description:
    "One line saying what changes and why. People see it on the approval and in the history.",
};
const path = (description: string) => ({
  type: "string",
  minLength: 1,
  maxLength: 1024,
  description,
});
const SHA = { type: "string", pattern: "^[0-9a-f]{64}$" };
const files = (required: readonly string[], properties: Record<string, unknown>) => ({
  type: "array",
  minItems: 1,
  maxItems: SHARED_FILES_PER_CALL_MAX,
  items: { type: "object", additionalProperties: false, required, properties },
});
const parameters = (list: Record<string, unknown>) => ({
  type: "object",
  additionalProperties: false,
  required: ["folder", "message", "files"],
  properties: { folder: FOLDER, message: MESSAGE, files: list },
});

const SAVE_PARAMETERS = parameters(
  files(["path", "from"], {
    path: path("Where the file goes inside the folder, for example reports/plan.md."),
    from: path(
      "The file you prepared, under /workspace but not under /workspace/projects, for example /workspace/drafts/plan.md.",
    ),
    base_sha256: {
      ...SHA,
      description:
        "To replace a file: the sha256sum of the folder's version you started from, taken when you copied it. Leave it out for a new file.",
    },
  }),
);

const DELETE_PARAMETERS = parameters(
  files(["path", "base_sha256"], {
    path: path("The file inside the folder."),
    base_sha256: { ...SHA, description: "The sha256sum of the file as you read it." },
    move_to: path(
      "Rename or move the file to this path in the folder instead of deleting it. Nothing may be there yet.",
    ),
  }),
);

export function sharedFilesTools(transport: ToolsTransport): ToolDefinitionLike[] {
  return [
    {
      name: TOOL_SAVE_SHARED_FILES,
      label: "Save shared files",
      description:
        "Add or replace files in a shared folder attached to this conversation, or in its project when that saves directly. Other people use these files. All files of one call become one new version. The user approves them first, unless they or the Workspace allowed saves to that folder before; the call waits for that. If a file changed since you read it, nothing is saved: read it again, merge, and call again.",
      promptSnippet: "Save prepared files to a shared folder",
      promptGuidelines: [
        "To change a shared file: copy it from /workspace/projects/<folder> to a folder elsewhere under /workspace and run sha256sum on the copy, edit the copy, then call save_shared_files with that hash as base_sha256. Put files that belong together in one call, and do not change them while the call waits.",
        "For one text file the user has open or wants to review as a diff first, use propose_file_edit with its path in the shared folder instead. Never use both for the same change.",
      ],
      parameters: SAVE_PARAMETERS,
      execute: (toolCallId, params) => call(transport, toolCallId, TOOL_SAVE_SHARED_FILES, params),
    },
    {
      name: TOOL_DELETE_SHARED_FILES,
      label: "Delete shared files",
      description:
        "Delete, rename or move files in a shared folder attached to this conversation, or in its project when that saves directly. Other people lose them there. The user approves every call; the call waits for that. All files of one call become one new version, and older versions stay in the history.",
      promptSnippet: "Delete, rename or move files in a shared folder",
      promptGuidelines: [
        "Use delete_shared_files only when the user asked for files of a shared folder to be deleted, renamed or moved.",
      ],
      parameters: DELETE_PARAMETERS,
      execute: (toolCallId, params) =>
        call(transport, toolCallId, TOOL_DELETE_SHARED_FILES, params),
    },
  ];
}

export function sharedFilesOutcomeText(outcome: SharedFilesOutcome): string {
  return outcome.status === "saved"
    ? `Saved as version #${outcome.seq} (${outcome.files} ${outcome.files === 1 ? "file" : "files"}).`
    : "Nothing to change: the files there already are like this.";
}

/** The input was checked by the server's policy check, which let this call through. */
async function call(
  transport: ToolsTransport,
  toolCallId: string,
  tool: typeof TOOL_SAVE_SHARED_FILES | typeof TOOL_DELETE_SHARED_FILES,
  params: unknown,
): Promise<ToolResultLike> {
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    throw new ToolFailure("invalid input");
  }
  const input = params as Record<string, unknown>;
  const problem = frameSizeProblem(toolCallId, tool, input);
  if (problem !== undefined) throw new ToolFailure(problem);
  if (Buffer.byteLength(JSON.stringify(input)) > SHARED_FILES_CALL_MAX_BYTES) {
    throw new ToolFailure("the call is too large to send: name fewer files at once");
  }
  const outcome = await transport.request(
    { op: OP_SHARED_FILES, tool_call_id: toolCallId, tool, input },
    { timeoutMs: SHARED_FILES_TIMEOUT_MS },
  );
  if (!outcome.ok) throw new ToolFailure(`${outcome.error.code}: ${outcome.error.message}`);
  if (!("op" in outcome) || outcome.op !== "shared_files") {
    throw new ToolFailure(`unexpected answer to ${tool}`);
  }
  return {
    content: [{ type: "text", text: sharedFilesOutcomeText(outcome.outcome) }],
    details: { ...outcome.outcome },
  };
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** The answer, or undefined when it is malformed (fail closed). */
export function parseSharedFilesReply(value: Record<string, unknown>): ToolsResponse | undefined {
  const raw = value.outcome;
  if (typeof raw !== "object" || raw === null) return undefined;
  const o = raw as Record<string, unknown>;
  const keys = Object.keys(o).sort().join(",");
  const head = { id: value.id as string, ok: true, op: "shared_files" } as const;
  if (o.status === "unchanged" && keys === "status") {
    return { ...head, outcome: { status: "unchanged" } };
  }
  if (o.status !== "saved" || keys !== "files,seq,status") return undefined;
  const { seq, files: count } = o;
  if (!isCount(seq) || !isCount(count)) return undefined;
  return { ...head, outcome: { status: "saved", seq, files: count } };
}
