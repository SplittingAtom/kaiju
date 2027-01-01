import type { HelloFrame, RunStartFrame } from "@kaiju/protocol/sandbox-wire";
import type { Config } from "../config.js";
import type { EgressWiring } from "../egress/egress-wiring.js";
import type { McpWiring } from "../mcp/pi-mcp-config.js";
import type { ModelWiring } from "../models/types.js";
import type { KernelManager } from "../notebook/manager.js";
import type { PiIdentities } from "../pi/identities.js";
import type { ReclaimProof } from "../workspace/sync.js";
import type { SkillEvalHooks } from "../skill-eval/hooks.js";
import type { SkillStore } from "../skills/store.js";
import type { ExecWiring } from "../threads/exec-wiring.js";
import type { BackoffPolicy } from "../wire/backoff.js";
import type { WireLogger } from "../wire/client.js";
import type { PaceLimits } from "../wire/pacer.js";
import type { ConflictListener, PushedFile } from "../workspace/sync.js";

/** What `Agent` (agent.ts) is built from. */
export interface AgentDeps {
  readonly config: Config;
  readonly logger: WireLogger;
  readonly readToken: () => Promise<string>;
  /** The server refused the wire token (KOBE-522): the session client re-trades. */
  readonly onTokenRejected?: (token: string, reason: string) => void;
  readonly agentVersion: string;
  readonly piVersion: string;
  readonly home: string;
  readonly parentEnv: Readonly<Record<string, string | undefined>>;
  readonly onExit: (code: number) => void;
  /** What the move of the pre-rename `.kobe` folder did at startup (KOBE-827), for `hello`. */
  readonly stateFolder?: HelloFrame["state_folder"];
  readonly backoff?: BackoffPolicy;
  readonly heartbeatTimeoutMs?: number;
  /** Outbound send pace (KOBE-429); default `SANDBOX_SEND_PACE`. Tests only. */
  readonly pace?: PaceLimits;
  readonly policyReadyTimeoutMs?: number;
  /** SIGTERM: how long a lost run's report waits for its frames to be acked (KOBE-444). */
  readonly lostAckTimeoutMs?: number;
  /**
   * Root-owned extensions (or `builtin:<name>`) loaded before kaiju-policy, which is always last
   * (KOBE-62 adds `builtin:mcp` here).
   */
  readonly extensions?: readonly string[];
  /** Model gateway wiring (KOBE-41); absent when the sandbox has no model access. */
  readonly models?: ModelWiring | undefined;
  /** Egress for Pi's tools (KOBE-39); absent outside Kaiju's pods. */
  readonly egress?: EgressWiring | undefined;
  /** The root-owned BASH_ENV script for tools when egress is not wired (KOBE-235). */
  readonly toolEnvScript?: string | undefined;
  /** mcp-proxy wiring (KOBE-111); absent: no `mcp` capability, runs get no connector tools. */
  readonly mcp?: McpWiring | undefined;
  /** Pi identities (KOBE-71); absent: Pi runs as the agent's uid. */
  readonly identities?: PiIdentities | undefined;
  /** `/proc` for the reclaim proof's quiet check (KOBE-733); tests point it at a fake. */
  readonly procRoot?: string;
  /** Workspace sync (KOBE-27): restore before runs, push after them and before stopping. */
  readonly workspace?: WorkspaceHooks;
  /**
   * kaiju-tools (KOBE-128): the root-owned extension file, as checked at startup. Present: Pi gets
   * the fd-4 channel and the agent announces the `artifacts` capability.
   */
  readonly toolsExtension?: string | undefined;
  /**
   * kaiju-codemode (KOBE-1076): the root-owned extension file, as checked at startup. Present: the
   * agent announces `codemode` and loads it for the runs whose agent has it on.
   */
  readonly codemodeExtension?: string | undefined;
  /**
   * The tool executor (KOBE-167): the root-owned kaiju-exec extension file and where the executor
   * program lives. Present: every Pi's built-in tools run in an executor under its partner uid.
   */
  readonly exec?: { readonly extension: string; readonly wiring: ExecWiring } | undefined;
  /** Skills store (KOBE-82); absent: runs that list skills fail instead of starting without them. */
  readonly skills?: SkillStore;
  /** Skill eval fixtures and snapshots (KOBE-325); present: the agent announces `skill_eval`. */
  readonly skillEval?: SkillEvalHooks;
  /** Thread kernels (KOBE-464); present: the agent announces `notebooks`. */
  readonly kernels?: KernelManager | undefined;
  /**
   * `ask_user` (KOBE-1170): overrides {@link ASK_USER_ON} (`agent/capabilities.ts`), for tests
   * only; still needs the tools channel.
   */
  readonly askUser?: boolean;
}

/** What the agent needs of workspace sync (`workspace/sync.ts`). */
export interface WorkspaceHooks {
  beforeRun(frame: RunStartFrame): Promise<void>;
  runEnded(): void;
  /**
   * Push one file now and return its synced entry (`share_file`, KOBE-149). Absent: this agent
   * has no workspace sync, so it does not announce the `files` capability.
   */
  pushPath?(rel: string): Promise<PushedFile>;
  /**
   * Push every local change now (`commit_project`, KOBE-580: the server commits what the
   * manifest holds). Absent: `commit_project` answers `not_allowed`.
   */
  pushAll?(): Promise<unknown>;
  /**
   * Pull the server's changes now (KOBE-1211): after an agent's save, or its refusal because a
   * shared file changed, the next read must find the new version.
   */
  pullNow?(): Promise<unknown>;
  /** Final push at shutdown. */
  flush(deadlineMs: number): Promise<unknown>;
  /**
   * KOBE-733: after the final flush and once the wire is closed, the reclaim proof (only when the
   * flush's push succeeded and the copy is then complete), bounded by `deadlineMs`.
   */
  prove?(proof: ReclaimProof, deadlineMs: number): Promise<unknown>;
  /**
   * The member moved files (`workspace.moved`, KOBE-304): replay the server's moves as local
   * renames now. Present: the agent announces `workspace_moves`.
   */
  movedOnServer?(): void;
  /**
   * Push every local change now and resolve whether it committed (`workspace.sync_now`,
   * KOBE-599: the Files panel's Refresh). Never rejects. Present: the agent announces
   * `workspace_sync_now`. With `projectId` (KOBE-1201) true also means that project's checkout
   * then holds nothing the server does not have.
   */
  syncNow?(projectId?: string): Promise<boolean>;
  /**
   * Hear about conflict copies the sync makes (KOBE-492). Present (with kaiju-tools, which tells
   * the model): the agent announces `sync_conflicts` and reports each one to the server.
   */
  onConflict?(listener: ConflictListener): void;
}
