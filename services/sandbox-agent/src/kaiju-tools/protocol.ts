/**
 * The fd-4 channel between the kaiju-tools Pi extension and kaiju-sandbox-agent (sandbox-internal; the
 * agent side is `tools/channel.ts`; shapes agreed in packages/protocol `artifacts.ts`, KOBE-127).
 * JSONL, LF-split, one JSON object per line, same framing and fail-closed rules as the policy
 * channel.
 *
 *   extension → agent   {"id","op":"artifact.put","tool_call_id","tool","input"}
 *                       {"id","op":"file.share","tool_call_id","tool":"share_file","input"}
 *                       {"id","op":"project.commit","tool_call_id","tool":"commit_project","input"}
 *                       {"id","op":"shared.files","tool_call_id","tool":"save_shared_files"|"delete_shared_files","input"}
 *                       {"id","op":"skill.draft_save","tool_call_id","tool":"save_skill_draft","input"}
 *                       {"id","op":"skill.draft_tool","tool_call_id","tool":"read_skill_draft"|…,"input"}
 *                       {"id","op":"agent.draft_tool","tool_call_id","tool":"read_agent_draft"|…,"input"}
 *                       {"id","op":"file.edit_propose","tool_call_id","tool":"propose_file_edit","input"}
 *                       {"id","op":"file.open","tool_call_id","tool":"open_file","input"}
 *   agent → extension   {"id","ok":true,"artifact_id","version"}            (artifact.put)
 *                       {"id","ok":true,"file_id","name","mime_type","size_bytes","scan",
 *                        "created_at","sha256"}                              (file.share)
 *                       {"id","ok":false,"error":{"code","message"}}
 *
 * Every op has its own `op` string; `remember` / `recall` (KOBE-157) use `memory.put` / `memory.read`, registered only when the agent sets
 * {@link TOOLS_MEMORY_ENV}. `share_file` (KOBE-149) is registered only when the agent sets
 * {@link TOOLS_FILES_ENV} (it announced the `files` capability; the server may then answer it).
 *
 * Dependency-free (node builtins only): the extension ships on its own, root-owned, without
 * node_modules. The values below mirror packages/protocol `artifacts.ts`; a test pins them.
 */
export const EXTENSION_NAME = "kaiju-tools";

/** Env var naming the inherited channel fd. Read once at load and removed from `process.env`. */
export const TOOLS_FD_ENV = "KAIJU_TOOLS_FD";
export const TOOLS_FD = 4;
export const TOOLS_TIMEOUT_MS = 30_000;

export const OP_ARTIFACT_PUT = "artifact.put";
export const OP_FILE_SHARE = "file.share";
export const OP_PROJECT_COMMIT = "project.commit";
/** KOBE-1211: `save_shared_files` and `delete_shared_files`. */
export const OP_SHARED_FILES = "shared.files";
export const OP_MEMORY_PUT = "memory.put";
export const OP_MEMORY_READ = "memory.read";
export const OP_MEMORY_SHOW = "memory.show";
export const OP_SKILL_DRAFT_SAVE = "skill.draft_save";
/** KOBE-962: the agent skill draft tools (read, edit, test, eval estimate, case suggestions). */
export const OP_SKILL_DRAFT_TOOL = "skill.draft_tool";
/** KOBE-1034: the agent draft tools (read, edit, scenarios, test, dry run, estimates, usage, models). */
export const OP_AGENT_DRAFT_TOOL = "agent.draft_tool";
export const OP_FILE_EDIT_PROPOSE = "file.edit_propose";
export const OP_FILE_OPEN = "file.open";
export const OP_NOTEBOOK_RUN = "notebook.run";
/** KOBE-848: `editor_read` (`editor_run` rides {@link OP_NOTEBOOK_RUN}). */
export const OP_EDITOR_READ = "editor.read";
/** KOBE-1170: `ask_user` shows its card with `ask.create`, then waits with `ask.poll`. */
export const OP_ASK_CREATE = "ask.create";
export const OP_ASK_POLL = "ask.poll";
export const OPS = [
  OP_ARTIFACT_PUT,
  OP_FILE_SHARE,
  OP_PROJECT_COMMIT,
  OP_SHARED_FILES,
  OP_MEMORY_PUT,
  OP_MEMORY_READ,
  OP_MEMORY_SHOW,
  OP_SKILL_DRAFT_SAVE,
  OP_SKILL_DRAFT_TOOL,
  OP_AGENT_DRAFT_TOOL,
  OP_FILE_EDIT_PROPOSE,
  OP_FILE_OPEN,
  OP_NOTEBOOK_RUN,
  OP_EDITOR_READ,
  OP_ASK_CREATE,
  OP_ASK_POLL,
] as const;

/** Env var set to `1` by an agent that announced the `memory` capability. Read once, removed. */
export const TOOLS_MEMORY_ENV = "KAIJU_TOOLS_MEMORY";
/** Env var naming the per-run memory file (memory-hooks.ts). Read once, removed. */
export const MEMORY_FILE_ENV = "KAIJU_MEMORY_FILE";
export const TOOL_REMEMBER = "remember";
export const TOOL_RECALL = "recall";
/** KOBE-399: shows one saved memory the run was given or recalled (read-only). */
export const TOOL_SHOW_MEMORY_ITEM = "show_memory_item";
/** Mirrors packages/protocol `memory.ts` (pinned by a test). */
export const MEMORY_FILE_MAX_BYTES = 64 * 1024;
export const MEMORY_PATH_MAX = 200;
export const MEMORY_QUERY_MAX = 500;
export const MEMORY_RECALL_MAX_FILES = 20;
export const MEMORY_RECALL_MAX_ITEMS = 8;

/** Env var set to `1` by an agent that announced the `files` capability. Read once, removed. */
export const TOOLS_FILES_ENV = "KAIJU_TOOLS_FILES";
export const TOOL_SHARE_FILE = "share_file";
/** Mirrors packages/protocol `files.ts` (pinned by a test). */
export const SHARE_PATH_MAX = 1024;
export const SHARE_DESCRIPTION_MAX = 500;
export const SHARE_NAME_MAX = 255;

/**
 * Env var set to `1` by an agent that announced the `projects` capability (KOBE-162). Read once,
 * removed. `commit_project` is registered only then; the server also checks the capability.
 */
export const TOOLS_PROJECTS_ENV = "KAIJU_TOOLS_PROJECTS";
/**
 * KOBE-580 (CM6): registered with the `projects` capability, active only in runs whose
 * `run.start.project.access` is `write` (the agent says so in the run's memory file).
 */
export const TOOL_COMMIT_PROJECT = "commit_project";
/** Mirrors packages/protocol `project-commits.ts` PROJECT_COMMIT_MESSAGE_MAX (pinned by a test). */
export const PROJECT_COMMIT_MESSAGE_MAX = 500;
/** The agent pushes the whole working copy before the server commits: allow for large files. */
export const PROJECT_COMMIT_TIMEOUT_MS = 5 * 60_000;

/**
 * Env var set to `1` by an agent that announced `shared_file_tools` (KOBE-1211). Read once, removed.
 * Both tools are registered only then, and listed only in runs with a place to save to.
 */
export const TOOLS_SHARED_FILES_ENV = "KAIJU_TOOLS_SHARED_FILES";
export const TOOL_SAVE_SHARED_FILES = "save_shared_files";
export const TOOL_DELETE_SHARED_FILES = "delete_shared_files";
/** Mirror packages/protocol `shared-file-tools.ts` (pinned by a test). */
export const SHARED_FILES_PER_CALL_MAX = 100;
export const SHARED_FILES_MESSAGE_MAX = 500;
/** The wire takes 256 KiB for this frame, and an approval shows at most 192 KiB. */
export const SHARED_FILES_CALL_MAX_BYTES = 160 * 1024;
/** The push, an hour for the approval (D29), and the save. */
export const SHARED_FILES_TIMEOUT_MS = 70 * 60_000;

/**
 * Env var set to `1` by an agent that announced the `skill_drafts` capability (KOBE-442). Read
 * once, removed. `save_skill_draft` is registered only then; the server also checks the capability.
 */
export const TOOLS_SKILL_DRAFTS_ENV = "KAIJU_TOOLS_SKILL_DRAFTS";
export const TOOL_SAVE_SKILL_DRAFT = "save_skill_draft";
/** Mirrors packages/protocol `skill-package/layout.ts` SKILL_NAME_PATTERN (pinned by a test). */
export const SKILL_NAME_RE = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Env var set to `1` by an agent that announced the `skill_draft_tools` capability (KOBE-962).
 * Read once, removed. The draft tools are registered only then; the server also checks it.
 */
export const TOOLS_SKILL_DRAFT_TOOLS_ENV = "KAIJU_TOOLS_SKILL_DRAFT_TOOLS";
/** Mirror packages/protocol `skill-draft-agent-tools.ts` (pinned by a test). */
export const SKILL_DRAFT_AGENT_TOOLS = [
  "read_skill_draft",
  "edit_skill_draft",
  "test_skill_draft",
  "run_skill_draft_eval",
  "suggest_cases",
] as const;
export const SKILL_DRAFT_EDIT_CHANGES_MAX = 50;
export const SKILL_DRAFT_EDIT_CONTENT_MAX = 512 * 1024;
export const SKILL_DRAFT_TEST_PROMPT_MAX = 8000;
export const SKILL_DRAFT_TEST_WAIT_MS = 120_000;
/** How long past the server's wait for a test reply the tool waits for the answer. */
export const SKILL_DRAFT_TEST_ANSWER_MARGIN_MS = 30_000;

/**
 * Env var set to `1` by an agent that announced the `agent_draft_tools` capability (KOBE-1034).
 * Read once, removed. The agent draft tools are registered only then; the server also checks it.
 */
export const TOOLS_AGENT_DRAFT_TOOLS_ENV = "KAIJU_TOOLS_AGENT_DRAFT_TOOLS";
/** Mirror packages/protocol `agent-draft-agent-tools.ts` (pinned by a test). */
export const AGENT_DRAFT_AGENT_TOOLS = [
  "read_agent_draft",
  "edit_agent_draft",
  "edit_agent_scenarios",
  "test_agent_draft",
  "dry_run_agent_draft",
  "run_agent_scenarios",
  "run_agent_orbit",
  "read_agent_draft_usage",
  "compare_agent_models",
] as const;
export const AGENT_DRAFT_PROMPT_MAX = 64 * 1024;
export const AGENT_DRAFT_TEST_PROMPT_MAX = 8000;
export const AGENT_DRAFT_TEST_WAIT_MS = 120_000;
export const AGENT_DRY_RUN_REQUEST_MAX = 4000;
export const AGENT_SCENARIO_CHANGES_MAX = 25;
/** How long past the server's wait for a test reply the tool waits for the answer. */
export const AGENT_DRAFT_TEST_ANSWER_MARGIN_MS = 30_000;

/**
 * Env var set to `1` by an agent that announced the `ask_user` capability (KOBE-1170). Read once,
 * removed. `ask_user` is registered only then; the server also checks the capability.
 */
export const TOOLS_ASK_USER_ENV = "KAIJU_TOOLS_ASK_USER";
export const TOOL_ASK_USER = "ask_user";
/** Mirror packages/protocol `ask-user.ts` (pinned by a test). */
export const ASK_USER_QUESTIONS_MAX = 4;
export const ASK_USER_OPTIONS_MIN = 2;
export const ASK_USER_OPTIONS_MAX = 8;
export const ASK_USER_TITLE_MAX = 80;
export const ASK_USER_PROMPT_MAX = 300;
export const ASK_USER_HINT_MAX = 200;
export const ASK_USER_OPTION_VALUE_MAX = 64;
export const ASK_USER_OPTION_LABEL_MAX = 100;
export const ASK_USER_OPTION_DESCRIPTION_MAX = 200;
export const ASK_USER_YES_NO_LABEL_MAX = 40;
export const ASK_USER_PLACEHOLDER_MAX = 100;
export const ASK_USER_TEXT_MAX = 2000;
export const ASK_USER_REQUEST_MAX_BYTES = 16 * 1024;
export const ASK_QUESTION_ID_RE = /^[a-z][a-z0-9_]{0,31}$/;
export const ASK_QUESTION_KINDS = ["single", "multi", "yes_no", "text"] as const;
export const ASK_DECLINE_REASONS = [
  "unattended",
  "limit",
  "secret_question",
  "busy",
  "disabled",
] as const;
/** The server holds a poll this long; the tool's own request deadline adds a margin. */
export const ASK_POLL_HOLD_MS = 25_000;
/** After `expires_at`, the tool keeps retrying a dropped poll this long (AU-2). */
export const ASK_POLL_GRACE_MS = 60_000;

/**
 * Env var set to `1` by an agent that announced the `file_edits` capability (KOBE-462). Read once,
 * removed. `propose_file_edit` is registered only then; the server also checks the capability.
 */
export const TOOLS_FILE_EDITS_ENV = "KAIJU_TOOLS_FILE_EDITS";
export const TOOL_PROPOSE_FILE_EDIT = "propose_file_edit";
/** KOBE-484: registered with `propose_file_edit` (same capability and env var). */
export const TOOL_OPEN_FILE = "open_file";
/** Mirror packages/protocol `file-editor.ts` (pinned by a test). */
export const FILE_EDIT_CONTENT_MAX_BYTES = 512 * 1024;
export const FILE_EDIT_SUMMARY_MAX = 500;
/** KOBE-879: most edits one `propose_file_edit` call may list. */
export const FILE_EDIT_EDITS_MAX = 100;

/**
 * Env var set to `1` by an agent that announced the `notebooks` capability (KOBE-464). Read once,
 * removed. `run_python` is registered only then; the server also checks the capability.
 */
export const TOOLS_NOTEBOOKS_ENV = "KAIJU_TOOLS_NOTEBOOKS";
export const TOOL_RUN_PYTHON = "run_python";
/** Mirror packages/protocol `notebooks.ts` (pinned by a test). */
export const NOTEBOOK_CODE_MAX_BYTES = 256 * 1024;
export const NOTEBOOK_TIMEOUT_DEFAULT_S = 600;
export const NOTEBOOK_TIMEOUT_MAX_S = 3600;
/** How long past the cell's own timeout the tool waits for the server (delivery, saving). */
export const NOTEBOOK_ANSWER_MARGIN_MS = 120_000;

/**
 * KOBE-848: `editor_run` and `editor_read`, registered with `run_python` (same capability and env
 * var). They work only on the `.py` file the user has open in the code editor (server-checked).
 */
export const TOOL_EDITOR_RUN = "editor_run";
export const TOOL_EDITOR_READ = "editor_read";
/** Mirror packages/protocol `editor-tools.ts` (pinned by a test). */
export const EDITOR_READ_WHATS = ["output", "log", "variables"] as const;
export const EDITOR_READ_TEXT_MAX_BYTES = 16 * 1024;
/** `editor_read` waits for a variables snapshot (5 s) and the trip; reads of stored runs are fast. */
export const EDITOR_READ_TIMEOUT_MS = 30_000;

export const TOOL_CREATE_ARTIFACT = "create_artifact";
export const TOOL_UPDATE_ARTIFACT = "update_artifact";

/** `artifact.put` and `policy.check` frames: the server closes the connection above 1 MiB. */
export const MAX_FRAME_BYTES = 1024 * 1024;
export const MAX_CONTENT_BYTES = 512 * 1024;
export const MAX_TITLE_LENGTH = 200;
/** One reply line from the agent; anything longer closes the channel (fail closed). */
export const MAX_REPLY_LINE_BYTES = 64 * 1024;
/** Requests in flight per Pi process. */
export const MAX_PENDING_REQUESTS = 16;
export const MAX_ID_LENGTH = 128;

export interface ToolsRequest {
  readonly id: string;
  readonly op: (typeof OPS)[number];
  readonly tool_call_id: string;
  /** Absent on the memory ops, whose frames carry no tool name (memory.ts). */
  readonly tool?: string;
  /** Every op but `ask.poll`, which names its question instead. */
  readonly input?: Record<string, unknown>;
  /** `ask.poll` only (KOBE-1170). */
  readonly question_id?: string;
}

export interface ToolsError {
  readonly code: string;
  readonly message: string;
}

export interface SharedFileFields {
  readonly file_id: string;
  readonly name: string;
  readonly mime_type: string;
  readonly size_bytes: number;
  readonly scan: string;
  readonly created_at: string;
  readonly sha256: string;
}

/** `commit_project` answer (CM6): what the server did with the commit. */
export type ProjectCommitOutcome =
  | { readonly status: "committed"; readonly seq: number }
  | { readonly status: "commit_conflict"; readonly head_seq: number }
  | { readonly status: "nothing_to_commit" }
  | { readonly status: "pending_approval" }
  /** KOBE-767: the project is a Repo; the commit went to a pull request on the git host. */
  | {
      readonly status: "pull_request";
      readonly branch: string;
      readonly number: number;
      readonly url: string;
      readonly opened: boolean;
    }
  /** KOBE-767: pushed straight to the Repo's default branch; `seq` Kaiju's copy, null if not yet. */
  | { readonly status: "pushed"; readonly branch: string; readonly seq: number | null };
export interface ProjectCommitAnswer {
  readonly ok: true;
  readonly op: "project_commit";
  readonly outcome: ProjectCommitOutcome;
}

/** `save_shared_files` and `delete_shared_files` answer (KOBE-1211). */
export type SharedFilesOutcome =
  | { readonly status: "saved"; readonly seq: number; readonly files: number }
  | { readonly status: "unchanged" };
export interface SharedFilesAnswer {
  readonly ok: true;
  readonly op: "shared_files";
  readonly outcome: SharedFilesOutcome;
}

/** `save_skill_draft` answer: the member's private Workbench draft, made or updated. */
export interface SkillDraftAnswer {
  readonly ok: true;
  readonly op: "skill_draft_save";
  readonly draft_id: string;
  readonly name: string;
  readonly created: boolean;
  readonly rev: number;
  readonly file_count: number;
  /** A new draft although the conversation had one: it was shared, or edited since. */
  readonly new_because?: "shared" | "edited";
}

/** A draft tool's answer (KOBE-962): the server's JSON result for the model. */
export interface SkillDraftToolAnswer {
  readonly ok: true;
  readonly op: "skill_draft_tool";
  readonly tool: (typeof SKILL_DRAFT_AGENT_TOOLS)[number];
  readonly result: Record<string, unknown>;
}

/** An agent draft tool's answer (KOBE-1034): the server's JSON result for the model. */
export interface AgentDraftToolAnswer {
  readonly ok: true;
  readonly op: "agent_draft_tool";
  readonly tool: (typeof AGENT_DRAFT_AGENT_TOOLS)[number];
  readonly result: Record<string, unknown>;
}

/** `propose_file_edit` answer: nothing was written; the member reviews and commits it. */
export interface FileEditAnswer {
  readonly ok: true;
  readonly op: "file_edit_propose";
  readonly status: "awaiting_user";
  readonly path: string;
  /** Absent for a proposed new file (KOBE-591). */
  readonly base_sha256?: string;
}

/** `open_file` answer (KOBE-484): the user's client opens `path`. */
export interface FileOpenAnswer {
  readonly ok: true;
  readonly op: "file_open";
  readonly path: string;
}

/** `run_python` answer: how the execution ended, its outputs as text for the model. */
export interface NotebookRunAnswer {
  readonly ok: true;
  readonly op: "notebook_run";
  readonly status: string;
  readonly execution_count: number | null;
  readonly text: string;
  readonly truncated: boolean;
  readonly saved: { readonly path: string; readonly sha256: string } | null;
}

/** `editor_read` answer (KOBE-848): the run pane's text, unfenced (the tool fences it). */
export interface EditorReadAnswer {
  readonly ok: true;
  readonly op: "editor_read";
  readonly what: (typeof EDITOR_READ_WHATS)[number];
  readonly text: string;
  readonly truncated: boolean;
}

export interface MemoryPutAnswer {
  readonly ok: true;
  readonly op: "put";
  readonly status: "applied" | "pending_approval";
  readonly scope: string;
  readonly path: string;
  readonly version?: number;
  readonly previous_version?: number;
}
/** A saved memory (semantic item) as `recall` and `show_memory_item` answer it (KOBE-399). */
export interface SavedMemoryItem {
  readonly id: string;
  readonly version: number;
  readonly scope: string;
  readonly kind: string;
  readonly statement: string;
  readonly policy: boolean;
  readonly pinned: boolean;
  readonly provenance: {
    readonly actor_kind: string;
    readonly as_of: string | null;
    readonly saved_on: string;
  };
}

export interface MemoryReadAnswer {
  readonly ok: true;
  readonly op: "read";
  readonly files: readonly {
    readonly scope: string;
    readonly path: string;
    readonly content?: string;
    readonly version: number;
  }[];
  readonly truncated: boolean;
  /** KOBE-399: saved memories matching a `recall({ query })`, best first; absent when none apply. */
  readonly items?: readonly SavedMemoryItem[];
}

export interface MemoryShowAnswer {
  readonly ok: true;
  readonly op: "show";
  readonly item: SavedMemoryItem & { readonly status: string };
}

/** `ask_user` still waits (KOBE-1170): poll again, until `expires_at` plus the grace. */
export interface AskWaitingAnswer {
  readonly ok: true;
  readonly op: "ask_waiting";
  readonly question_id: string;
  readonly expires_at: string;
}

/** `ask_user` resolved: the result for the model (checked by `parseAskReply`). */
export interface AskResultAnswer {
  readonly ok: true;
  readonly op: "ask_result";
  readonly question_id: string;
  readonly result: Record<string, unknown> & { readonly status: string };
}

export type ToolsResponse =
  | ({ readonly id: string } & AskWaitingAnswer)
  | ({ readonly id: string } & AskResultAnswer)
  | ({ readonly id: string } & MemoryPutAnswer)
  | ({ readonly id: string } & MemoryReadAnswer)
  | ({ readonly id: string } & MemoryShowAnswer)
  | ({ readonly id: string } & ProjectCommitAnswer)
  | ({ readonly id: string } & SharedFilesAnswer)
  | ({ readonly id: string } & SkillDraftAnswer)
  | ({ readonly id: string } & SkillDraftToolAnswer)
  | ({ readonly id: string } & AgentDraftToolAnswer)
  | ({ readonly id: string } & FileEditAnswer)
  | ({ readonly id: string } & FileOpenAnswer)
  | ({ readonly id: string } & NotebookRunAnswer)
  | ({ readonly id: string } & EditorReadAnswer)
  | {
      readonly id: string;
      readonly ok: true;
      readonly artifact_id: string;
      readonly version: number;
    }
  | ({ readonly id: string; readonly ok: true } & SharedFileFields)
  | { readonly id: string; readonly ok: false; readonly error: ToolsError };
