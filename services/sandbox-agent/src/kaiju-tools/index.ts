import {
  askUserEnabled,
  connectTools,
  fileEditsEnabled,
  filesEnabled,
  memoryEnabled,
  memoryFile,
  notebooksEnabled,
  projectsEnabled,
  sharedFilesEnabled,
  registerKaijuTools,
  skillDraftsEnabled,
  skillDraftToolsEnabled,
  agentDraftToolsEnabled,
  type ExtensionApiLike,
} from "./extension.js";
import type { ToolsTransport } from "./tools.js";

/**
 * kaiju-tools: the Pi 1.0.x extension that gives the model Kaiju's own tools (spec D13; KOBE-128):
 * `create_artifact` and `update_artifact`, `share_file` (only when the agent announced the `files`
 * capability: KAIJU_TOOLS_FILES=1), `commit_project` (only with `projects`: KAIJU_TOOLS_PROJECTS=1; `commit_project` listed only in runs whose viewer may edit the project), `save_shared_files` and `delete_shared_files` (only with `shared_file_tools`: KAIJU_TOOLS_SHARED_FILES=1, KOBE-1211; listed only in runs with a place to save to), `save_skill_draft` (only with `skill_drafts`: KAIJU_TOOLS_SKILL_DRAFTS=1), the skill draft tools `read_skill_draft`, `edit_skill_draft`, `test_skill_draft`, `run_skill_draft_eval` and `suggest_cases` (only with `skill_draft_tools`: KAIJU_TOOLS_SKILL_DRAFT_TOOLS=1, KOBE-962), the nine agent draft tools `read_agent_draft` … `compare_agent_models` (only with `agent_draft_tools`: KAIJU_TOOLS_AGENT_DRAFT_TOOLS=1, KOBE-1034), `propose_file_edit` and `open_file` (only with `file_edits`: KAIJU_TOOLS_FILE_EDITS=1), `run_python`, `editor_run` and `editor_read` (only with `notebooks`: KAIJU_TOOLS_NOTEBOOKS=1), `ask_user` (only with `ask_user`: KAIJU_TOOLS_ASK_USER=1, KOBE-1170) and `remember` / `recall` (only when the agent announced `memory`: KAIJU_TOOLS_MEMORY=1). Each call goes
 * through kaiju-policy first (it is the last extension, so it checks the tool call before this
 * extension's `execute` runs), then to kaiju-sandbox-agent on fd 4 (`KAIJU_TOOLS_FD`), which forwards
 * it to the Kaiju server; the server's answer is the tool result.
 *
 * Self-contained by design: imports only node builtins and files in this directory, because the
 * image ships it on its own (root-owned, read-only, `/opt/kaiju/pi-extensions/kaiju-tools`). It holds
 * no credential and no server address: the channel is its only way out.
 *
 * The channel is opened once per Pi process (module scope); a re-evaluated module finds the fd
 * variable gone and registers nothing.
 */
let transport: ToolsTransport | undefined;
let files = false;
let projects = false;
let sharedFiles = false;
let skillDrafts = false;
let skillDraftTools = false;
let agentDraftTools = false;
let fileEdits = false;
let notebooks = false;
let askUser = false;
let memory = false;
let memoryPath: string | undefined;
let connected = false;

export default function kaijuTools(pi: ExtensionApiLike): void {
  if (!connected) {
    connected = true;
    files = filesEnabled(process.env);
    projects = projectsEnabled(process.env);
    sharedFiles = sharedFilesEnabled(process.env);
    skillDrafts = skillDraftsEnabled(process.env);
    skillDraftTools = skillDraftToolsEnabled(process.env);
    agentDraftTools = agentDraftToolsEnabled(process.env);
    fileEdits = fileEditsEnabled(process.env);
    notebooks = notebooksEnabled(process.env);
    askUser = askUserEnabled(process.env);
    memory = memoryEnabled(process.env);
    memoryPath = memoryFile(process.env);
    transport = connectTools({
      env: process.env,
      // stderr only: stdout is Pi's RPC stream.
      warn: (message) => process.stderr.write(`${message}\n`),
    });
  }
  registerKaijuTools(pi, transport, {
    files,
    projects,
    sharedFiles,
    skillDrafts,
    skillDraftTools,
    agentDraftTools,
    fileEdits,
    notebooks,
    askUser,
    memory,
    memoryFile: memoryPath,
  });
}
