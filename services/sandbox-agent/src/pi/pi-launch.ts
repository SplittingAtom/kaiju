import path from "node:path";
import { KAIJU_TOOLS_FD } from "@kaiju/protocol";
import { type PiThreadConfig, type RunMcpContext } from "@kaiju/protocol/sandbox-wire";
import { EXEC_FD, EXEC_FD_ENV } from "../kaiju-exec/protocol.js";
import { KAIJU_PROVIDER_ID } from "../kaiju-models/protocol.js";
import type { RunModel } from "../models/types.js";
import {
  needsToolSearch,
  resourceHiddenTools,
  TOOL_SEARCH_EXTENSION,
} from "../mcp/pi-mcp-config.js";

/**
 * How a thread's `pi --mode rpc` process is started.
 *
 * Environment: built from an allow-list, never inherited. The agent's own environment (server URL,
 * sandbox id, token file path, anything a pod spec adds) does not reach Pi or the tools Pi runs. No
 * provider or MCP credential exists in the sandbox at all (D13, D27, D30); model gateway and MCP
 * proxy wiring belong to KOBE-41 / KOBE-62 and arrive as further allow-listed, credential-free
 * variables or flags.
 *
 * Lockdown (verified against Pi 1.0.0 `--help` and a real-Pi test): model-run code can write
 * `$HOME` and `/workspace`, so Pi must not load anything from there. Pi's config directory
 * (`PI_CODING_AGENT_DIR`, where Pi reads user extensions, `settings.json` incl.
 * `defaultProjectTrust`, `mcp.json`, `AGENTS.md`, and writes `auth.json`) is a private directory
 * created fresh for each Pi process right before it starts and removed when it exits
 * (threads/thread.ts; Pi 1.0.0 writes `auth.json` and a lock there on every credential read, so it
 * cannot be read-only). `--no-extensions` stops extension discovery and built-ins (explicit `-e`
 * paths still load: that is how kaiju-policy, KOBE-36, and kaiju-models, KOBE-41, are added, from
 * root-owned paths); `--no-approve` ignores project-local
 * `.pi/` files; `--no-context-files` stops `AGENTS.md`/`CLAUDE.md` discovery (Kaiju's instructions
 * come from agent files, D19; a model-written AGENTS.md would otherwise be a persistent prompt
 * injection across threads); `--no-skills` / `--no-prompt-templates` / `--no-themes` stop discovery.
 * Skills (KOBE-82) are registered the one way Pi 1.0.0 documents for explicit paths: one repeatable
 * `--skill <dir>` per effective skill (explicit paths still load under `--no-skills`, like `-e`
 * under `--no-extensions`); the directories are the agent's read-only skills store, never anything
 * under `$HOME` or `/workspace`.
 */
export const POLICY_CHANNEL_FD = 3;
/** The kaiju-tools channel (KOBE-128, artifacts.ts): fd 4, only when the extension is loaded. */
export const TOOLS_CHANNEL_FD = KAIJU_TOOLS_FD;
/** The kaiju-exec channel (KOBE-167, kaiju-exec/protocol.ts): fd 5, only when the extension is loaded. */
export const EXEC_CHANNEL_FD = EXEC_FD;

export const PI_LOCKDOWN_ARGS = [
  "--no-extensions",
  "--no-approve",
  "--no-context-files",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
] as const;

const INHERITED_ENV = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "TMPDIR"] as const;

export interface PiLaunch {
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  /** Identity of the launch: a running process with a different key is restarted when idle. */
  readonly key: string;
  /** Pi gets the kaiju-tools channel as its fd 4 (the process is spawned with a fifth pipe). */
  readonly toolsChannel: boolean;
  /** Pi gets the kaiju-exec channel as its fd 5 (the process is spawned with a sixth pipe). */
  readonly execChannel: boolean;
  /**
   * The agent's system prompt (KOBE-123), when the run has a non-empty one. Never an argument: the
   * thread writes it to a file in Pi's runtime directory at spawn and adds
   * `--append-system-prompt <file>` (pi/system-prompt-file.ts), so it is neither in `ps` nor bound
   * by the argument size limit.
   */
  readonly systemPrompt?: string;
  /**
   * The run's effective MCP connectors (KOBE-111), only when there are some: the thread writes
   * Pi's `mcp.json` from it (mcp/pi-mcp-config.ts) and Pi loads `builtin:mcp`.
   */
  readonly mcp?: RunMcpContext;
  /**
   * Pi gets a per-run memory file (KOBE-157, memory/context-file.ts): the thread creates it at spawn
   * and rewrites it before every prompt, so memory changes never change the launch key.
   */
  readonly memoryFile: boolean;
}

export interface PiLaunchInput {
  readonly sessionFile: string;
  readonly home: string;
  /**
   * kaiju-models (KOBE-41): a root-owned, read-only file, loaded right before kaiju-policy when the
   * sandbox has model gateway access. The model travels in the per-process model file and is not
   * part of the launch key, so a model change between runs never restarts Pi.
   */
  readonly modelsExtension?: string | undefined;
  /**
   * The model Pi starts on (KOBE-279), with {@link modelsExtension}: `--model kaiju/<gateway
   * model>`, outside the launch key. Without it a Pi restarted on a session resumes the branch's
   * model, which only works when Pi's asynchronous auth check of the extension's provider happened
   * to finish first; otherwise Pi starts with no model and the run's selection is recorded as a
   * model change that never happened.
   */
  readonly model?: RunModel | null | undefined;
  /**
   * kaiju-tools (KOBE-128): a root-owned, read-only file that registers Kaiju's own tools, loaded
   * right before kaiju-policy (which therefore checks its calls) and given the channel on fd 4.
   * Absent: no fd 4, no tools (the agent then does not announce the `artifacts` capability).
   */
  readonly toolsExtension?: string | undefined;
  /**
   * kaiju-exec (KOBE-167): a root-owned, read-only file that replaces Pi's seven built-in tools with
   * ones that run in the thread's executor (its partner uid), loaded right before kaiju-policy and
   * given the channel on fd 5. Absent: Pi runs its tools itself, as before.
   */
  readonly execExtension?: string | undefined;
  /**
   * kaiju-codemode (KOBE-1076): a root-owned, read-only file that registers Pi's `codemode` without
   * its model helpers. Loaded only when the run's config has `codemode: true`.
   */
  readonly codemodeExtension?: string | undefined;
  /**
   * The agent announced the `files` capability (KOBE-149): the extension then registers
   * `share_file`. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsFiles?: boolean | undefined;
  /**
   * The agent announced the `projects` capability (KOBE-162): the extension then registers
   * `commit_project`. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsProjects?: boolean | undefined;
  /**
   * The agent announced `shared_file_tools` (KOBE-1211): the extension then registers
   * `save_shared_files` and `delete_shared_files`. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsSharedFiles?: boolean | undefined;
  /**
   * The agent announced the `skill_drafts` capability (KOBE-442): the extension then registers
   * `save_skill_draft`. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsSkillDrafts?: boolean | undefined;
  /**
   * The agent announced `skill_draft_tools` (KOBE-962): the extension then registers the draft
   * tools. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsSkillDraftAgentTools?: boolean | undefined;
  /**
   * The agent announced `agent_draft_tools` (KOBE-1034): the extension then registers the agent
   * draft tools. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsAgentDraftTools?: boolean | undefined;
  /**
   * The agent announced the `file_edits` capability (KOBE-462): the extension then registers
   * `propose_file_edit`. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsFileEdits?: boolean | undefined;
  /** The agent announced `notebooks` (KOBE-464): kaiju-tools registers `run_python`. */
  readonly toolsNotebooks?: boolean | undefined;
  /** The agent announced `ask_user` (KOBE-1170): kaiju-tools registers `ask_user`. */
  readonly toolsAskUser?: boolean | undefined;
  /**
   * The agent announced the `memory` capability (KOBE-157): the extension then registers `remember`
   * and `recall`. Meaningful only with {@link toolsExtension}.
   */
  readonly toolsMemory?: boolean | undefined;
  /**
   * The kaiju-policy extension (KOBE-36): a root-owned, read-only file. Always loaded, always the
   * **last** `-e`: Pi runs `tool_call` handlers in extension load order (verified Pi 1.0.0), so the
   * last one sees the final, possibly mutated input, and nobody can change it after the check.
   */
  readonly policyExtension: string;
  /**
   * Other extensions to load with `-e`, before kaiju-policy (e.g. `builtin:mcp`, KOBE-62). Must be
   * root-owned paths outside anything the sandbox user can write, or `builtin:<name>`.
   */
  readonly extensions?: readonly string[];
  /**
   * Skill directories to register, one `--skill` each (KOBE-82): the run's effective skills as
   * materialized by the skills store. Exactly these, in this order.
   */
  readonly skillDirs?: readonly string[];
  /** `run.start.mcp` (KOBE-111): when it lists servers Pi gets `builtin:mcp` and a per-session `mcp.json`. */
  readonly mcp?: RunMcpContext | undefined;
  readonly parentEnv: Readonly<Record<string, string | undefined>>;
  readonly config?: PiThreadConfig | undefined;
}

export function buildPiLaunch(input: PiLaunchInput): PiLaunch {
  const args = ["--mode", "rpc", "--session", input.sessionFile, ...PI_LOCKDOWN_ARGS];
  const policy = path.resolve(input.policyExtension);
  const models =
    input.modelsExtension === undefined ? undefined : path.resolve(input.modelsExtension);
  const tools = input.toolsExtension === undefined ? undefined : path.resolve(input.toolsExtension);
  const exec = input.execExtension === undefined ? undefined : path.resolve(input.execExtension);
  const codemode =
    input.codemodeExtension === undefined ? undefined : path.resolve(input.codemodeExtension);
  const mcp = input.mcp !== undefined && input.mcp.servers.length > 0 ? input.mcp : undefined;
  if (mcp !== undefined) args.push("--extension", "builtin:mcp");
  // KOBE-1067: deferred connectors are found with Pi's `tool_search` (not loaded otherwise, as
  // `--no-extensions` stops the built-ins); the MCP extension activates it for them.
  const toolSearch = needsToolSearch(mcp);
  if (toolSearch) args.push("--extension", TOOL_SEARCH_EXTENSION);
  // KOBE-1121: the resource template listing when no connector has approved templates. Pi's own
  // `--exclude-tools` (never registered, so never declared, not even on the first request, which
  // the MCP extension builds after kaiju-policy's hooks ran); a call to it is "not found".
  const excluded = resourceHiddenTools(mcp);
  if (excluded.length > 0) args.push("--exclude-tools", excluded.join(","));
  for (const extension of input.extensions ?? []) {
    // kaiju-policy only once, last: a second copy would find the channel taken and block everything.
    const resolved = extension.startsWith("builtin:") ? undefined : path.resolve(extension);
    if (extension === "builtin:mcp" && mcp !== undefined) continue;
    if (extension === TOOL_SEARCH_EXTENSION && toolSearch) continue;
    if (resolved !== undefined && [policy, models, tools, exec, codemode].includes(resolved))
      continue;
    args.push("--extension", extension);
  }
  if (input.modelsExtension !== undefined) args.push("--extension", input.modelsExtension);
  if (input.toolsExtension !== undefined) args.push("--extension", input.toolsExtension);
  if (input.execExtension !== undefined) args.push("--extension", input.execExtension);
  // KOBE-1076: only for an agent with codemode on; part of the key through the arguments.
  if (input.config?.codemode === true && input.codemodeExtension !== undefined)
    args.push("--extension", input.codemodeExtension);
  args.push("--extension", input.policyExtension);
  for (const dir of input.skillDirs ?? []) args.push("--skill", path.resolve(dir));
  const config = input.config;
  if (config?.thinking_level !== undefined) args.push("--thinking", config.thinking_level);
  // Not in the key (below): the model file carries the run's model to a running Pi.
  const keyArgs = [...args];
  if (models !== undefined && input.model != null) {
    args.push("--model", `${KAIJU_PROVIDER_ID}/${input.model.gatewayModel}`);
  }
  // Seam (not wired here): mcp_servers → KOBE-62. The system prompt is wired at spawn (see
  // `PiLaunch.systemPrompt`). Both change `key`, so a thread restarts Pi when its config changes.

  const env: Record<string, string> = {};
  for (const name of INHERITED_ENV) {
    const value = input.parentEnv[name];
    if (value !== undefined) env[name] = value;
  }
  env.PATH ??= "/usr/local/bin:/usr/bin:/bin";
  env.HOME = input.home;
  // PI_CODING_AGENT_DIR and KAIJU_MODEL_FILE name per-process paths: the thread adds them at spawn.
  env.PI_SKIP_VERSION_CHECK = "1";
  env.PI_OFFLINE = "1";
  // Pi is a Node process the tools it runs can signal: SIGUSR1 must not open an inspector in it.
  env.NODE_OPTIONS = "--disable-sigusr1";
  // Pi must not run code another uid could have left for it (KOBE-196): no jiti transpile cache
  // (`$TMPDIR/jiti`, trusted by file name and a hash of public source) and no V8 compile cache.
  env.JITI_FS_CACHE = "false";
  env.NODE_DISABLE_COMPILE_CACHE = "1";
  env.KAIJU_POLICY_FD = String(POLICY_CHANNEL_FD);
  if (input.toolsExtension !== undefined) env.KAIJU_TOOLS_FD = String(TOOLS_CHANNEL_FD);
  if (input.execExtension !== undefined) env[EXEC_FD_ENV] = String(EXEC_CHANNEL_FD);
  if (input.toolsExtension !== undefined && input.toolsFiles === true) env.KAIJU_TOOLS_FILES = "1";
  if (input.toolsExtension !== undefined && input.toolsProjects === true)
    env.KAIJU_TOOLS_PROJECTS = "1";
  if (input.toolsExtension !== undefined && input.toolsSharedFiles === true)
    env.KAIJU_TOOLS_SHARED_FILES = "1";
  if (input.toolsExtension !== undefined && input.toolsSkillDrafts === true)
    env.KAIJU_TOOLS_SKILL_DRAFTS = "1";
  if (input.toolsExtension !== undefined && input.toolsSkillDraftAgentTools === true)
    env.KAIJU_TOOLS_SKILL_DRAFT_TOOLS = "1";
  if (input.toolsExtension !== undefined && input.toolsAgentDraftTools === true)
    env.KAIJU_TOOLS_AGENT_DRAFT_TOOLS = "1";
  if (input.toolsExtension !== undefined && input.toolsFileEdits === true)
    env.KAIJU_TOOLS_FILE_EDITS = "1";
  if (input.toolsExtension !== undefined && input.toolsNotebooks === true)
    env.KAIJU_TOOLS_NOTEBOOKS = "1";
  if (input.toolsExtension !== undefined && input.toolsMemory === true)
    env.KAIJU_TOOLS_MEMORY = "1";
  if (input.toolsExtension !== undefined && input.toolsAskUser === true)
    env.KAIJU_TOOLS_ASK_USER = "1";
  // KOBE-776: built-ins Pi is not offered (kaiju-policy removes them from its active tools).
  if (config?.hidden_tools !== undefined && config.hidden_tools.length > 0) {
    env.KAIJU_HIDDEN_TOOLS = config.hidden_tools.join(",");
  }

  // The model is deliberately not part of the key (see `modelsExtension`).
  const key = JSON.stringify({
    args: keyArgs,
    agent: config?.agent ?? null,
    system_prompt: config?.system_prompt ?? null,
    skills: config?.skills ?? null,
    skill_bundles: config?.skill_bundles ?? null,
    mcp_servers: config?.mcp_servers ?? null,
    mcp: mcp ?? null,
    // Only when set, so the keys of runs without it (and their Pi processes) stay as they were.
    ...(config?.hidden_tools === undefined ? {} : { hidden_tools: config.hidden_tools }),
  });
  const systemPrompt = config?.system_prompt;
  return {
    args,
    env,
    key,
    memoryFile: input.toolsExtension !== undefined && input.toolsMemory === true,
    toolsChannel: input.toolsExtension !== undefined,
    execChannel: input.execExtension !== undefined,
    ...(mcp === undefined ? {} : { mcp }),
    ...(systemPrompt === undefined || systemPrompt === "" ? {} : { systemPrompt }),
  };
}
