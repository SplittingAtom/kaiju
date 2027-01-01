import { fstatSync } from "node:fs";
import net from "node:net";
import type { Duplex } from "node:stream";
import { ToolsClient, type ToolsClientOptions } from "./client.js";
import {
  installMemoryHooks,
  registerProjectHooks,
  registerSharedFilesHooks,
  type MemoryHooksApi,
} from "./memory-hooks.js";
import { commitProjectTool } from "./project-commit-tool.js";
import { sharedFilesTools } from "./shared-files-tools.js";
import { recallTool, rememberTool, showMemoryItemTool } from "./memory-tools.js";
import {
  MEMORY_FILE_ENV,
  TOOLS_FD_ENV,
  TOOLS_FILES_ENV,
  TOOLS_MEMORY_ENV,
  TOOLS_PROJECTS_ENV,
  TOOLS_SHARED_FILES_ENV,
  TOOLS_SKILL_DRAFTS_ENV,
  TOOLS_SKILL_DRAFT_TOOLS_ENV,
  TOOLS_AGENT_DRAFT_TOOLS_ENV,
  TOOLS_FILE_EDITS_ENV,
  TOOLS_NOTEBOOKS_ENV,
  TOOLS_ASK_USER_ENV,
} from "./protocol.js";
import { askUserTool } from "./ask-user-tool.js";
import { saveSkillDraftTool } from "./skill-draft-tool.js";
import { skillDraftAgentTools } from "./skill-draft-agent-tools.js";
import { agentDraftAgentTools } from "./agent-draft-agent-tools.js";
import { proposeFileEditTool } from "./file-edit-tool.js";
import { openFileTool } from "./open-file-tool.js";
import { runPythonTool } from "./notebook-tool.js";
import { editorReadTool, editorRunTool } from "./editor-tools.js";
import {
  artifactTools,
  shareFileTool,
  type ToolDefinitionLike,
  type ToolsTransport,
} from "./tools.js";

/** The slice of Pi's `ExtensionAPI` kaiju-tools uses. */
export interface ExtensionApiLike extends Partial<MemoryHooksApi> {
  registerTool(tool: ToolDefinitionLike): unknown;
}

export interface KaijuToolsDeps {
  /** `process.env`: the fd variable is read once and deleted, so tools Pi spawns never see it. */
  readonly env: Record<string, string | undefined>;
  readonly openChannel?: (fd: number) => Duplex;
  readonly clientOptions?: ToolsClientOptions;
  readonly warn?: (message: string) => void;
}

/**
 * Connect to the agent's end of the channel. Undefined when there is none (an agent without the
 * `artifacts` capability passes no fd): then no tool is registered, so old agents keep working and
 * the model is never offered a tool that cannot work.
 */
export function connectTools(deps: KaijuToolsDeps): ToolsTransport | undefined {
  const raw = deps.env[TOOLS_FD_ENV];
  Reflect.deleteProperty(deps.env, TOOLS_FD_ENV);
  if (raw === undefined) return undefined;
  if (!/^[0-9]{1,4}$/.test(raw) || Number(raw) < 4) {
    deps.warn?.(`kaiju-tools: invalid ${TOOLS_FD_ENV}; no tools registered`);
    return undefined;
  }
  try {
    return new ToolsClient((deps.openChannel ?? openSocketFd)(Number(raw)), deps.clientOptions);
  } catch (error) {
    deps.warn?.(
      `kaiju-tools: cannot open the channel: ${(error as Error).message}; no tools registered`,
    );
    return undefined;
  }
}

/**
 * Whether the agent enabled `share_file` (it announced the `files` capability to the server).
 * Read once and removed, like the fd variable. Anything but `1` is off, so an old agent, which
 * never sets it, gets no `share_file` from a newer image.
 */
export function filesEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_FILES_ENV];
  Reflect.deleteProperty(env, TOOLS_FILES_ENV);
  return raw === "1";
}

/** Whether the agent announced the `projects` capability (KAIJU_TOOLS_PROJECTS=1); read once, removed. */
export function projectsEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_PROJECTS_ENV];
  Reflect.deleteProperty(env, TOOLS_PROJECTS_ENV);
  return raw === "1";
}

/** Whether the agent announced `shared_file_tools` (KAIJU_TOOLS_SHARED_FILES=1, KOBE-1211); read once, removed. */
export function sharedFilesEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_SHARED_FILES_ENV];
  Reflect.deleteProperty(env, TOOLS_SHARED_FILES_ENV);
  return raw === "1";
}

/** Whether the agent announced `skill_drafts` (KAIJU_TOOLS_SKILL_DRAFTS=1, KOBE-442); read once, removed. */
export function skillDraftsEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_SKILL_DRAFTS_ENV];
  Reflect.deleteProperty(env, TOOLS_SKILL_DRAFTS_ENV);
  return raw === "1";
}

/** Whether the agent announced `skill_draft_tools` (KAIJU_TOOLS_SKILL_DRAFT_TOOLS=1, KOBE-962); read once, removed. */
export function skillDraftToolsEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_SKILL_DRAFT_TOOLS_ENV];
  Reflect.deleteProperty(env, TOOLS_SKILL_DRAFT_TOOLS_ENV);
  return raw === "1";
}

/** Whether the agent announced `agent_draft_tools` (KAIJU_TOOLS_AGENT_DRAFT_TOOLS=1, KOBE-1034); read once, removed. */
export function agentDraftToolsEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_AGENT_DRAFT_TOOLS_ENV];
  Reflect.deleteProperty(env, TOOLS_AGENT_DRAFT_TOOLS_ENV);
  return raw === "1";
}

/** Whether the agent announced `file_edits` (KAIJU_TOOLS_FILE_EDITS=1, KOBE-462); read once, removed. */
export function fileEditsEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_FILE_EDITS_ENV];
  Reflect.deleteProperty(env, TOOLS_FILE_EDITS_ENV);
  return raw === "1";
}

/** Whether the agent announced `notebooks` (KAIJU_TOOLS_NOTEBOOKS=1, KOBE-464); read once, removed. */
export function notebooksEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_NOTEBOOKS_ENV];
  Reflect.deleteProperty(env, TOOLS_NOTEBOOKS_ENV);
  return raw === "1";
}

/** Whether the agent announced `ask_user` (KAIJU_TOOLS_ASK_USER=1, KOBE-1170); read once, removed. */
export function askUserEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_ASK_USER_ENV];
  Reflect.deleteProperty(env, TOOLS_ASK_USER_ENV);
  return raw === "1";
}

/** Whether the agent announced the `memory` capability (KAIJU_TOOLS_MEMORY=1); read once, removed. */
export function memoryEnabled(env: Record<string, string | undefined>): boolean {
  const raw = env[TOOLS_MEMORY_ENV];
  Reflect.deleteProperty(env, TOOLS_MEMORY_ENV);
  return raw === "1";
}

/** The per-run memory file named by KAIJU_MEMORY_FILE; read once and removed like the other variables. */
export function memoryFile(env: Record<string, string | undefined>): string | undefined {
  const raw = env[MEMORY_FILE_ENV];
  Reflect.deleteProperty(env, MEMORY_FILE_ENV);
  return raw === undefined || raw === "" ? undefined : raw;
}

export function registerKaijuTools(
  pi: ExtensionApiLike,
  transport: ToolsTransport | undefined,
  options: {
    readonly files?: boolean;
    readonly projects?: boolean;
    /** KOBE-1211: `save_shared_files` and `delete_shared_files`. */
    readonly sharedFiles?: boolean;
    readonly skillDrafts?: boolean;
    /** KOBE-962: the agent skill draft tools. */
    readonly skillDraftTools?: boolean;
    /** KOBE-1034: the agent draft tools. */
    readonly agentDraftTools?: boolean;
    readonly fileEdits?: boolean;
    readonly notebooks?: boolean;
    /** KOBE-1170: `ask_user`. */
    readonly askUser?: boolean;
    readonly memory?: boolean;
    readonly memoryFile?: string | undefined;
  } = {},
): void {
  if (transport === undefined) return;
  for (const tool of artifactTools(transport)) pi.registerTool(tool);
  if (options.files === true) pi.registerTool(shareFileTool(transport));
  if (options.projects === true) {
    // KOBE-580: listed only while the run's viewer may edit the project. Without Pi's
    // active-tools API it is never registered (fail closed: a reader must not be offered it).
    if (pi.on && pi.getActiveTools && pi.setActiveTools) {
      pi.registerTool(commitProjectTool(transport));
      registerProjectHooks(pi as MemoryHooksApi, options.memoryFile);
    }
  }
  // KOBE-1211: listed only while the run has a place to save to; fail closed like the commit.
  if (options.sharedFiles === true && pi.on && pi.getActiveTools && pi.setActiveTools) {
    for (const tool of sharedFilesTools(transport)) pi.registerTool(tool);
    registerSharedFilesHooks(pi as MemoryHooksApi, options.memoryFile);
  }
  if (options.skillDrafts === true) pi.registerTool(saveSkillDraftTool(transport));
  if (options.skillDraftTools === true)
    for (const tool of skillDraftAgentTools(transport)) pi.registerTool(tool);
  if (options.agentDraftTools === true)
    for (const tool of agentDraftAgentTools(transport)) pi.registerTool(tool);
  if (options.fileEdits === true) {
    pi.registerTool(proposeFileEditTool(transport));
    pi.registerTool(openFileTool(transport)); // KOBE-484
  }
  if (options.notebooks === true) {
    pi.registerTool(runPythonTool(transport));
    // KOBE-848: the open .py file in the code editor (the server limits them to that file).
    pi.registerTool(editorRunTool(transport));
    pi.registerTool(editorReadTool(transport));
  }
  if (options.askUser === true) pi.registerTool(askUserTool(transport));
  if (options.memory === true) {
    pi.registerTool(rememberTool(transport));
    pi.registerTool(recallTool(transport));
    pi.registerTool(showMemoryItemTool(transport)); // KOBE-399
    // Active only for runs that have memory on (the agent says so in the run's memory file).
    if (pi.on && pi.getActiveTools && pi.setActiveTools) {
      installMemoryHooks(pi as MemoryHooksApi, options.memoryFile);
    }
  }
}

/** fd 4 must be the socket the agent passed. */
function openSocketFd(fd: number): Duplex {
  if (!fstatSync(fd).isSocket()) throw new Error(`fd ${fd} is not a socket`);
  const socket = new net.Socket({ fd, readable: true, writable: true });
  // Never keep Pi alive on its own account: Pi's lifetime is its stdin's.
  socket.unref();
  return socket;
}
