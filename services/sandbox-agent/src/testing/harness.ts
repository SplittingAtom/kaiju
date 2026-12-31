import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import type { KernelManager } from "../notebook/manager.js";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXAMPLE_IDS } from "@kaiju/protocol/testing";
import { Agent, type WorkspaceHooks } from "../agent.js";
import type { AgentDeps } from "../agent/deps.js";
import { loadConfig } from "../config.js";
import { FakeServer, type FakeServerOptions } from "./fake-server.js";
import type { EgressWiring } from "../egress/egress-wiring.js";
import type { ModelWiring } from "../models/types.js";
import type { McpWiring } from "../mcp/pi-mcp-config.js";
import type { PiIdentities } from "../pi/identities.js";
import type { SkillEvalHooks } from "../skill-eval/hooks.js";
import type { SkillStore } from "../skills/store.js";
import type { ExecWiring } from "../threads/exec-wiring.js";
import type { PaceLimits } from "../wire/pacer.js";

export const FAKE_PI = fileURLToPath(new URL("./fake-pi.mjs", import.meta.url));
export const TOKEN = "test-wire-token-0123456789";
export const SANDBOX_ID = EXAMPLE_IDS.sandbox;
export const THREAD = EXAMPLE_IDS.thread;
export const THREAD_2 = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f61";
export const RUN = EXAMPLE_IDS.run;
export const RUN_2 = "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6072";

export const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  debug: () => undefined,
};

export interface Harness {
  readonly server: FakeServer;
  readonly agent: Agent;
  readonly dir: string;
  readonly workspace: string;
  readonly sessions: string;
  readonly exits: number[];
  commandsLog(threadId?: string): Promise<Record<string, unknown>[]>;
  close(): Promise<void>;
}

export interface HarnessOptions {
  readonly server?: Partial<FakeServerOptions>;
  /** The agent's logger (default: silent). */
  readonly logger?: typeof silentLogger;
  readonly env?: Record<string, string>;
  readonly piBin?: string;
  readonly heartbeatTimeoutMs?: number;
  /** The agent's send pace (KOBE-429; default `SANDBOX_SEND_PACE`). The fake server has no limit. */
  readonly pace?: PaceLimits;
  readonly policyReadyTimeoutMs?: number;
  /** How long SIGTERM waits for a lost run's frames to be acked (KOBE-444); default the agent's. */
  readonly lostAckTimeoutMs?: number;
  readonly extensions?: readonly string[];
  /** Model gateway wiring (KOBE-41); absent = no model access, as before. */
  readonly models?: ModelWiring;
  /** Egress wiring for Pi's tools (KOBE-39); absent = none, as before. */
  readonly egress?: EgressWiring;
  /** The root-owned BASH_ENV script for tools without egress (KOBE-235); absent = none. */
  readonly toolEnvScript?: string;
  /** mcp-proxy wiring (KOBE-111); absent = no `mcp` capability. */
  readonly mcp?: McpWiring;
  readonly workspace?: (workspaceDir: string) => WorkspaceHooks;
  /**
   * Pi identities (KOBE-71): Pi runs under them, so the test directories are opened up the way
   * the pod's volumes are (traversable; the workspace group-writable and setgid), the token file
   * stays the agent's own, and runtime dirs go to `runtimeDir` if given (another filesystem).
   */
  readonly identities?: PiIdentities;
  readonly runtimeDir?: string;
  /** kaiju-tools (KOBE-128): the extension file; absent = no fd 4 and no `artifacts` capability. */
  readonly toolsExtension?: string;
  /** kaiju-codemode (KOBE-1076): the extension file; absent = no `codemode` capability. */
  readonly codemodeExtension?: string;
  /** `ask_user` on for this agent (KOBE-1170; off by default until the answer card ships). */
  readonly askUser?: boolean;
  /** Skills store (KOBE-82); absent = this sandbox cannot materialize skills. */
  readonly skills?: SkillStore;
  /** The agent's TMPDIR (default: none, so /tmp): where Pi's private HOME/TMPDIR go (KOBE-196). */
  readonly tmpRoot?: string;
  /** The tool executor (KOBE-167); absent = Pi runs its own tools, as before. */
  readonly exec?: { readonly extension: string; readonly wiring: ExecWiring };
  /** Skill eval hooks (KOBE-325); absent = no `skill_eval` capability. */
  readonly skillEval?: (workspaceDir: string) => SkillEvalHooks;
  /** Thread kernels (KOBE-464); absent = no `notebooks` capability. */
  readonly kernels?: KernelManager;
  /** `/proc` for the reclaim proof's quiet check (KOBE-733). */
  readonly procRoot?: string;
  /** The state folder move's outcome the agent reports in `hello` (KOBE-827). */
  readonly stateFolder?: AgentDeps["stateFolder"];
}

/** The fake Pi ignores the file; it plays kaiju-policy's handshake itself (see fake-pi.mjs). */
export const FAKE_POLICY_EXTENSION = "/opt/kaiju/pi-extensions/kaiju-policy/index.js";

export async function startHarness(options: HarnessOptions = {}): Promise<Harness> {
  const server = await FakeServer.start({ token: TOKEN, ...options.server });
  const dir = await mkdtemp(path.join(tmpdir(), "kaiju-agent-"));
  const workspace = path.join(dir, "workspace");
  const sessions = path.join(workspace, ".kaiju", "sessions");
  await mkdir(workspace, { recursive: true });
  const tokenFile = path.join(dir, "token");
  await writeFile(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
  if (options.identities !== undefined) {
    await chmod(dir, 0o755);
    await chmod(workspace, 0o2775);
  }
  const config = loadConfig({
    KAIJU_SERVER_URL: server.url,
    KAIJU_SANDBOX_ID: SANDBOX_ID,
    KAIJU_SANDBOX_TOKEN_FILE: tokenFile,
    KAIJU_WORKSPACE_DIR: workspace,
    KAIJU_SESSION_DIR: sessions,
    KAIJU_PI_BIN: options.piBin ?? FAKE_PI,
    // Each Pi gets a private directory under here (its PI_CODING_AGENT_DIR and model file).
    KAIJU_PI_RUNTIME_DIR: options.runtimeDir ?? path.join(dir, "pi-runtime"),
    KAIJU_POLICY_EXTENSION: FAKE_POLICY_EXTENSION,
    ...options.env,
  });
  const exits: number[] = [];
  let closed = false;
  const agent = new Agent({
    config,
    logger: options.logger ?? silentLogger,
    readToken: async () => (await readFile(tokenFile, "utf8")).trim(),
    agentVersion: "0.0.0-test",
    piVersion: "1.0.0",
    home: path.join(dir, "home"),
    parentEnv: {
      PATH: process.env.PATH,
      SECRET_IN_AGENT_ENV: "must-not-leak",
      ...(options.tmpRoot === undefined ? {} : { TMPDIR: options.tmpRoot }),
    },
    onExit: (code) => exits.push(code),
    backoff: { baseMs: 20, maxMs: 100, floorMs: 10 },
    ...(options.heartbeatTimeoutMs === undefined
      ? {}
      : { heartbeatTimeoutMs: options.heartbeatTimeoutMs }),
    ...(options.pace === undefined ? {} : { pace: options.pace }),
    ...(options.extensions === undefined ? {} : { extensions: options.extensions }),
    ...(options.models === undefined ? {} : { models: options.models }),
    ...(options.egress === undefined ? {} : { egress: options.egress }),
    ...(options.toolEnvScript === undefined ? {} : { toolEnvScript: options.toolEnvScript }),
    ...(options.mcp === undefined ? {} : { mcp: options.mcp }),
    ...(options.identities === undefined ? {} : { identities: options.identities }),
    ...(options.toolsExtension === undefined ? {} : { toolsExtension: options.toolsExtension }),
    ...(options.codemodeExtension === undefined
      ? {}
      : { codemodeExtension: options.codemodeExtension }),
    ...(options.askUser === undefined ? {} : { askUser: options.askUser }),
    ...(options.skills === undefined ? {} : { skills: options.skills }),
    ...(options.exec === undefined ? {} : { exec: options.exec }),
    ...(options.skillEval === undefined ? {} : { skillEval: options.skillEval(workspace) }),
    ...(options.kernels === undefined ? {} : { kernels: options.kernels }),
    ...(options.procRoot === undefined ? {} : { procRoot: options.procRoot }),
    ...(options.stateFolder === undefined ? {} : { stateFolder: options.stateFolder }),
    ...(options.workspace === undefined ? {} : { workspace: options.workspace(workspace) }),
    ...(options.policyReadyTimeoutMs === undefined
      ? {}
      : { policyReadyTimeoutMs: options.policyReadyTimeoutMs }),
    ...(options.lostAckTimeoutMs === undefined
      ? {}
      : { lostAckTimeoutMs: options.lostAckTimeoutMs }),
  });
  agent.start();
  await server.waitFor((f) => f.type === "hello");
  return {
    server,
    agent,
    dir,
    workspace,
    sessions,
    exits,
    async commandsLog(threadId = THREAD) {
      const text = await readFile(path.join(sessions, `${threadId}.jsonl.commands.jsonl`), "utf8");
      return text
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
    async close() {
      if (closed) return;
      closed = true;
      await agent.stop(500);
      await server.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export { until } from "./until.js";

export function runStart(message: string, extra: Record<string, unknown> = {}) {
  return { type: "run.start", run_id: RUN, thread_id: THREAD, message, ...extra };
}
