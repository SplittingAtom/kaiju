import {
  CAPABILITY_CODEMODE,
  CAPABILITY_GIT,
  CAPABILITY_MCP,
  CAPABILITY_MCP_DEFERRED,
  CAPABILITY_MCP_RESOURCES,
  type RunStartFrame,
  type ServerToSandboxFrame,
} from "@kaiju/protocol/sandbox-wire";
import {
  CAPABILITY_AGENT_DRAFT_TOOLS,
  CAPABILITY_ATTACHED_FOLDERS,
  MARKED_FOLDERS_MAX_BYTES,
  CAPABILITY_FILE_EDITS,
  CAPABILITY_MEMORY,
  CAPABILITY_PROJECTS,
  CAPABILITY_SHARED_FILE_TOOLS,
  CAPABILITY_SKILL_DRAFT_TOOLS,
  CAPABILITY_SYNC_CONFLICTS,
  type AgentDraftChangeNote,
  type RunFolderContext,
} from "@kaiju/protocol";
import { withTeam } from "@kaiju/db";
import { runFolderContext } from "../../projects/folder-context.js";
import { loadRunGitContext } from "../../git/sandbox-git.js";
import { runGitRepo } from "../../git/working-copy.js";
import { untoldNotes, type AgentNotes } from "../../sync-conflicts/store.js";
import type { CommandRow } from "../commands.js";
import { runAgentDraftChanges, runSkillDraftChanges, type DraftTold } from "./draft-notes.js";
import type { DeliveryEnv } from "./env.js";
import { memoryPlan, runStartMemory, type MemoryRecord } from "./memory-plan.js";

/** What a `run.start` remembers until the sandbox accepts it (`settle`). */
export interface RunStartHooks {
  /** Freshly picked memories, recorded on acceptance (KOBE-382). */
  recordMemory(pending: MemoryRecord): void;
  /** Sync conflict ids the start carried, marked told on acceptance (KOBE-492). */
  conflictsCarried(ids: readonly string[]): void;
  /**
   * Skill (KOBE-962) and agent (KOBE-1045) drafts whose members' changes the start carried,
   * marked told on acceptance. Called once per start.
   */
  draftChangesCarried(drafts: readonly DraftTold[]): void;
}

export type { DraftTold };

/** A start tries twice, so a busy workspace holds it up for about 5 s (KOBE-1208). */
const FILES_LOCK_TIMEOUT = "2500ms";

/**
 * The `run.start` as this agent may take it (KOBE-707: moved out of delivery.ts): the member's
 * project files reconciled first, memory and sync conflicts added, and every field the agent did
 * not announce left out (an older agent runs without it rather than failing on an unknown key).
 */
export async function prepareRunStart(
  env: DeliveryEnv,
  row: CommandRow,
  frame: RunStartFrame,
  start: ServerToSandboxFrame,
  hooks: RunStartHooks,
): Promise<ServerToSandboxFrame> {
  const { host } = env;
  let out = start;
  // Project files: the user's workspace is brought in line with their memberships before the
  // sandbox pulls it at run start (KOBE-162). Never blocks or fails the run; see ProjectMounts.
  // An eval sandbox (KOBE-325) has no member workspace and gets no memory: an eval sees only
  // its case's fixtures, the same for every member.
  const evalSandbox = host.target.evalThreadId !== undefined;
  let filesStale = false;
  if (!evalSandbox && env.ctx.projectMounts) {
    const { teamId, userId } = host.target;
    const update = () =>
      env.ctx.projectMounts?.reconcileUser(teamId, userId, { lockTimeout: FILES_LOCK_TIMEOUT });
    // Once more when it failed; then the run goes on and its agent is told (KOBE-1208).
    filesStale = (await update()) === false && (await update()) === false;
  }
  // Memory indexes only reach agents that know the field (KOBE-156).
  // The agent version's memory setting (KOBE-646): `off` sends no memory at all (the sandbox
  // then lists no memory tools; the policy check denies them too).
  // Semantic memory (KOBE-382) rides inside it, only for agents announcing `semantic_memory`:
  // the full block for `all`, Site Policy alone for `notes_only` and `off` (Policy reaches every
  // run, Chris 2026-11-13), nothing for evals, eval cases or builder test chats.
  const plan =
    !evalSandbox && host.hasCapability(CAPABILITY_MEMORY)
      ? await memoryPlan(env, row.runId)
      : undefined;
  if (plan !== undefined && row.runId !== null) {
    const run = { runId: row.runId, threadId: row.threadId };
    const memory = await runStartMemory(env, plan, run, frame, hooks.recordMemory);
    if (memory) out = { ...out, memory } as ServerToSandboxFrame;
  }
  // Project instructions only reach agents that know the field (KOBE-159): an older agent runs
  // without them rather than failing on an unknown key.
  if (!host.hasCapability(CAPABILITY_PROJECTS)) {
    const { project: _project, ...rest } = out as RunStartFrame;
    out = rest as ServerToSandboxFrame;
  }
  // An agent without the shared file tools doesn't know this field (KOBE-1211).
  const { project } = out as RunStartFrame;
  if (project?.saves_directly && !host.hasCapability(CAPABILITY_SHARED_FILE_TOOLS)) {
    const { saves_directly: _direct, ...known } = project;
    out = { ...out, project: known } as ServerToSandboxFrame;
  }
  // The conversation's shared folders (KOBE-1208), read after the reconcile above so that what the
  // agent is told is what its sandbox gets.
  if (!evalSandbox && host.hasCapability(CAPABILITY_ATTACHED_FOLDERS)) {
    const folders = await runFolders(env, row.threadId);
    if (folders.length > 0) out = { ...out, folders } as ServerToSandboxFrame;
    if (filesStale) out = { ...out, shared_files_stale: true } as ServerToSandboxFrame;
  }
  // App cards (KOBE-440) go to every agent: every supported image (Pi 1.6 and later, KOBE-1112)
  // announces `app_cards` and `kaiju_names`, so the shims for older images are gone.
  // The viewed file (KOBE-462) only reaches agents that fence it; an older one runs without it.
  if (!host.hasCapability(CAPABILITY_FILE_EDITS)) {
    const { viewing: _viewing, ...rest } = out as RunStartFrame;
    out = rest as ServerToSandboxFrame;
  }
  // Sync conflicts of this thread its agent was not told about (KOBE-492): marked told here.
  if (!evalSandbox && host.hasCapability(CAPABILITY_SYNC_CONFLICTS)) {
    const notes = await runConflicts(env, row.threadId);
    if (notes.conflicts.length > 0) {
      out = { ...out, sync_conflicts: [...notes.conflicts] } as ServerToSandboxFrame;
      // Told once the sandbox accepts the run (`settle`); a lost start leaves them untold.
      hooks.conflictsCarried(notes.ids);
    }
  }
  // Members' changes to this conversation's skill drafts (KOBE-962, SB-10) and agent drafts
  // (KOBE-1045, AB-11) since its agent saw them: marked told once the sandbox accepts the run.
  const told: DraftTold[] = [];
  if (!evalSandbox && host.hasCapability(CAPABILITY_SKILL_DRAFT_TOOLS)) {
    const notes = await runSkillDraftChanges(env, row.threadId);
    if (notes.length > 0) {
      out = { ...out, skill_draft_changes: notes } as ServerToSandboxFrame;
      for (const n of notes)
        told.push({ kind: "skill", draft_id: n.draft_id, thread_id: row.threadId, rev: n.rev });
    }
  }
  if (!evalSandbox && host.hasCapability(CAPABILITY_AGENT_DRAFT_TOOLS)) {
    const notes = (await runAgentDraftChanges(env, row.threadId)).map((n) =>
      host.hasCapability(CAPABILITY_CODEMODE) ? n : withoutCodemodeField(n),
    );
    if (notes.length > 0) {
      out = { ...out, agent_draft_changes: notes } as ServerToSandboxFrame;
      for (const n of notes)
        told.push({ kind: "agent", draft_id: n.agent_id, thread_id: row.threadId, rev: n.rev });
    }
  }
  if (told.length > 0) hooks.draftChangesCarried(told);
  // Git identity and connected organizations (KOBE-764): only for agents that write the tools'
  // git config, never for eval sandboxes (no member workspace, the same for every member).
  const { git: _git, ...withoutGit } = out as RunStartFrame;
  out = withoutGit as ServerToSandboxFrame;
  if (!evalSandbox && host.hasCapability(CAPABILITY_GIT)) {
    const git = await runGit(env, row.threadId);
    if (git !== undefined) out = { ...out, git } as ServerToSandboxFrame;
  }
  // Same for the per-session MCP config (KOBE-111): an agent without it has no connector tools.
  if (!host.hasCapability(CAPABILITY_MCP)) {
    const { mcp: _mcp, ...rest } = out as RunStartFrame;
    out = rest as ServerToSandboxFrame;
  } else if (!host.hasCapability(CAPABILITY_MCP_DEFERRED)) {
    // KOBE-1067: an older agent's strict schema refuses `tool_exposure`; it keeps every tool direct.
    out = withoutToolExposure(out as RunStartFrame) as ServerToSandboxFrame;
  }
  if (host.hasCapability(CAPABILITY_MCP) && !host.hasCapability(CAPABILITY_MCP_RESOURCES)) {
    // KOBE-1121: an older agent's strict schema refuses the resource flags; it gets no resources.
    out = withoutResources(out as RunStartFrame) as ServerToSandboxFrame;
  }
  // KOBE-1076: an agent that can't load codemode is not told of it (the policy check still denies
  // `codemode` to a run whose agent has it off).
  if (!host.hasCapability(CAPABILITY_CODEMODE)) {
    out = withoutCodemode(out as RunStartFrame) as ServerToSandboxFrame;
  }
  return out;
}

/** The start without `config.codemode`, for agents before KOBE-1076. */
export function withoutCodemode(frame: RunStartFrame): RunStartFrame {
  if (frame.config?.codemode === undefined) return frame;
  const { codemode: _codemode, ...config } = frame.config;
  return { ...frame, config };
}

/** A draft note without the field name an older agent's strict schema refuses (KOBE-1076). */
export function withoutCodemodeField(note: AgentDraftChangeNote): AgentDraftChangeNote {
  return { ...note, fields: note.fields.filter((f) => f !== "codemode") };
}

/** The start with every connector `direct` (no `tool_exposure`), for agents before KOBE-1067. */
export function withoutToolExposure(frame: RunStartFrame): RunStartFrame {
  if (frame.mcp === undefined) return frame;
  return {
    ...frame,
    mcp: {
      ...frame.mcp,
      servers: frame.mcp.servers.map(({ tool_exposure: _exposure, ...server }) => server),
    },
  };
}

/**
 * The start without connector resources, for agents before KOBE-1121: the flags dropped and the
 * connectors listed only for their resources (no tool) left out.
 */
export function withoutResources(frame: RunStartFrame): RunStartFrame {
  if (frame.mcp === undefined) return frame;
  return {
    ...frame,
    mcp: {
      ...frame.mcp,
      servers: frame.mcp.servers
        .filter((server) => server.tools.length > 0)
        .map(({ resources: _resources, resource_templates: _templates, ...server }) => server),
    },
  };
}

/** `run.start.folders`; a failed read means the agent is not told (the files are there anyway). */
async function runFolders(env: DeliveryEnv, threadId: string): Promise<RunFolderContext[]> {
  try {
    const { teamId, userId } = env.host.target;
    return await withTeam(env.ctx.db, teamId, (tx) =>
      runFolderContext(
        tx,
        { teamId, userId },
        threadId,
        env.ctx.projectMounts?.markedFoldersMaxBytes ?? MARKED_FOLDERS_MAX_BYTES,
      ),
    );
  } catch (err) {
    env.host.log.warn({ err }, "run.start.folders could not be read; sent without it");
    return [];
  }
}

/** `run.start.sync_conflicts`; a failed read means no note (the rows stay untold). */
async function runConflicts(env: DeliveryEnv, threadId: string): Promise<AgentNotes> {
  try {
    const { teamId, userId } = env.host.target;
    return await untoldNotes(env.ctx.db, { teamId, userId }, threadId);
  } catch (err) {
    env.host.log.warn({ err }, "run.start.sync_conflicts could not be read; sent without it");
    return { ids: [], conflicts: [] };
  }
}

/**
 * `run.start.git`; a failed read means none (git keeps its safe defaults, no identity). With the
 * thread in a Repo, `repo` names its working copy (KOBE-767); a failed read of that leaves it out.
 */
async function runGit(env: DeliveryEnv, threadId: string): Promise<RunStartFrame["git"]> {
  const siteHost = env.ctx.gitSiteHost;
  if (siteHost === undefined) return undefined;
  let context: RunStartFrame["git"];
  try {
    context = await loadRunGitContext(env.ctx.db, env.host.target, siteHost);
  } catch (err) {
    env.host.log.warn({ err }, "run.start.git could not be read; sent without it");
    return undefined;
  }
  if (context === undefined) return undefined;
  try {
    const repo = await runGitRepo(env.ctx.db, env.host.target, threadId, context);
    return repo === undefined ? context : { ...context, repo };
  } catch (err) {
    env.host.log.warn({ err }, "run.start.git.repo could not be read; sent without it");
    return context;
  }
}
