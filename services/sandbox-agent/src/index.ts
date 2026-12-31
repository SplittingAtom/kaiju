import { adoptLegacyEnv } from "@kaiju/protocol/legacy-env";
import { constants } from "node:fs";
import { access, mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Agent, type AgentDeps } from "./agent.js";
import { loadConfig, type Config } from "./config.js";
import { hardenProcess } from "./harden.js";
import { logger } from "./logger.js";
import { sweepRuntimeDir } from "./models/runtime-dir.js";
import type { EgressWiring } from "./egress/egress-wiring.js";
import type { McpWiring } from "./mcp/pi-mcp-config.js";
import type { ModelWiring } from "./models/types.js";
import { loadPiIdentities, type PiIdentities } from "./pi/identities.js";
import { buildPiLaunch } from "./pi/pi-launch.js";
import { createKernelLauncher } from "./notebook/launcher.js";
import { KernelManager } from "./notebook/manager.js";
import { checkExtensionFile, checkPolicyExtensionFile } from "./policy/extension-file.js";
import { sweepPiPrivateDirs } from "./threads/exec-wiring.js";
import { SessionClient } from "./session/exchange.js";
import { sessionTokenKeeper } from "./session/keepers.js";
import { createSkillFetcher } from "./skills/client.js";
import { createSkillEvalHooks } from "./skill-eval/hooks.js";
import { SkillStore } from "./skills/store.js";
import { piVersion as readPiVersion, readAgentVersion } from "./version.js";
import { SyncClient } from "./workspace/client.js";
import { WorkspaceSync } from "./workspace/sync.js";
import { STATE_FOLDER_EXIT_CODE } from "@kaiju/protocol";
import {
  StateFolderStartError,
  stateFolderAtStart,
  writeStartFailure,
  type StateFolderReport,
} from "./workspace/state-folder.js";

/**
 * kaiju-sandbox-agent entry point: the sandbox's main process (D13). Dials out to the server; opens
 * no listening socket. Exits non-zero on invalid configuration (fail fast).
 */
const SHUTDOWN_DEADLINE_MS = 10_000;

async function main(): Promise<void> {
  // KOBE-748: old KOBE_* names (a SandboxTemplate written by an older server) move to KAIJU_*
  // before anything reads process.env; Pi and its tools inherit the new names.
  adoptLegacyEnv(process.env);
  hardenProcess(process);
  const loaded = loadConfig(process.env);
  // Fail fast: without kaiju-policy no thread could start (KOBE-36), so say why at startup. Pi gets
  // the resolved path.
  const checked = {
    ...loaded,
    policyExtension: await checkPolicyExtensionFile(loaded.policyExtension),
    // Set (the image does) means wanted: a file the sandbox user could edit fails startup.
    ...(loaded.toolsExtension === undefined
      ? {}
      : { toolsExtension: await checkExtensionFile(loaded.toolsExtension, "kaiju-tools") }),
    ...(loaded.codemodeExtension === undefined
      ? {}
      : {
          codemodeExtension: await checkExtensionFile(loaded.codemodeExtension, "kaiju-codemode"),
        }),
  };
  const home = process.env.HOME ?? "/home/kaiju";
  // KOBE-71: private by default; what Pi identities must reach (workspace files, session files,
  // runtime dirs) gets its mode explicitly.
  process.umask(0o077);
  // KOBE-827: the pre-rename `/workspace/.kobe` becomes `.kaiju` before anything else touches the
  // volume (sync, Pi, kernels, tools); one rename, never a merge (workspace/state-folder.ts). A
  // failed move stops the start here (StateFolderStartError), so nothing creates `.kaiju` and the
  // next start retries on a clean volume.
  const stateFolder = await stateFolderAtStart(checked.workspaceDir).catch(
    async (error: unknown) => {
      if (error instanceof StateFolderStartError) {
        logStateFolder(error.report);
        // The server's stall check reads these (KOBE-827 review round 2): a fixed reason, a distinct code.
        await writeStartFailure(error.report);
      }
      throw error;
    },
  );
  logStateFolder(stateFolder);
  // Pi identities first: they decide how the runtime directories are laid out, and an agent that
  // was asked for them but cannot provide them must not start Pi under the agent's uid instead.
  const identities = await piIdentities(checked);
  // The tool executor (KOBE-167) needs the pairs from the pod spec: decided right after.
  const exec = await toolExecutor(checked, identities);
  // Pi's private runtime directories live here: leftovers of an earlier agent (a pod restart)
  // are swept first, so no stale token outlives its process; the version probe gets its own dir.
  const swept = await sweepRuntimeDir(checked.piRuntimeDir, { identities });
  if (swept > 0) logger.warn({ removed: swept }, "removed stale Pi runtime directories");
  // Pi's private HOME/TMPDIR (KOBE-196) live on the scratch volume: same rule.
  const sweptPrivate = await sweepPiPrivateDirs(process.env.TMPDIR ?? "/tmp", identities);
  if (sweptPrivate > 0) logger.warn({ removed: sweptPrivate }, "removed stale Pi private dirs");
  const probeDir = path.join(checked.piRuntimeDir, "version-probe");
  await mkdir(probeDir, { recursive: true, mode: 0o700 });
  const piEnv = {
    ...buildPiLaunch({
      sessionFile: "-",
      // The probe runs as the agent: nothing of the (world-writable) home volume reaches it.
      home: probeDir,
      policyExtension: checked.policyExtension,
      parentEnv: process.env,
    }).env,
    PI_CODING_AGENT_DIR: probeDir,
  };
  // Kaiju's pods carry a bootstrap token only: trade it for the sandbox id and session tokens
  // (retried until the server assigns this pod) before dialling the wire. In parallel with the
  // version probes: both sit on the cold-start path (D14).
  const session =
    loaded.bootstrapTokenFile === undefined
      ? undefined
      : new SessionClient({
          serverUrl: loaded.serverUrl,
          bootstrapTokenFile: loaded.bootstrapTokenFile,
          logger,
        });
  const [agentVersion, piVersion, grant, models, egress, mcp] = await Promise.all([
    readAgentVersion(new URL("../package.json", import.meta.url)),
    readPiVersion(loaded.piBin, piEnv),
    session?.grant(),
    modelWiring(checked, session),
    egressWiring(checked, session),
    mcpWiring(checked, session),
  ]);
  const config = grant ? { ...checked, sandboxId: grant.sandboxId } : checked;
  // Thread kernels (KOBE-464): each takes an identity of its own from the same pool, and reaches
  // the internet through egress-proxy as the shell tool does.
  const kernels = await kernelManager(checked, identities, home, egress);
  logger.info(
    {
      server: config.connectUrl,
      sandbox_id: config.sandboxId,
      agentVersion,
      piVersion,
      models: models === undefined ? "off" : models.gatewayUrl,
      egress: egress === undefined ? "off" : egress.proxyUrl,
    },
    "sandbox-agent starting",
  );

  const readToken = session
    ? () => session.wireToken()
    : async () => {
        const token = (await readFile(config.tokenFile, "utf8")).trim();
        if (token === "") throw new Error("sandbox token file is empty");
        return token;
      };
  // KOBE-27: /workspace ↔ S3 through the server (no storage credentials in the sandbox). The
  // restore starts now, in parallel with the wire and Pi; runs wait for it.
  const workspace =
    config.workspaceSyncIntervalMs > 0
      ? new WorkspaceSync({
          root: config.workspaceDir,
          client: new SyncClient({ serverUrl: config.serverUrl, readToken }),
          logger,
          intervalMs: config.workspaceSyncIntervalMs,
        })
      : undefined;
  // KOBE-82: the run's effective skills, fetched from the server (never from object storage) and
  // materialized read-only for the Pi uids. Emptied now: an earlier agent's skills are stale.
  const skills =
    config.skillsDir === undefined
      ? undefined
      : new SkillStore({
          root: config.skillsDir,
          identities: identities !== undefined,
          fetch: createSkillFetcher({ serverUrl: config.serverUrl, readToken }),
          log: logger,
        });
  await skills?.init();
  // KOBE-325: a skill eval's fixtures and after-snapshot (the server sends these only to an eval
  // sandbox, whose /workspace is an emptyDir with sync off).
  const skillEval = createSkillEvalHooks({
    workspaceDir: config.workspaceDir,
    serverUrl: config.serverUrl,
    readToken,
  });
  const agent = new Agent({
    config,
    ...(skills === undefined ? {} : { skills }),
    skillEval,
    logger,
    readToken,
    // KOBE-522: a refused wire token (signing-key change) re-trades the bootstrap token, and every
    // keeper picks up the new grant. Wire-detected only: the agent never sees the gateway's or the
    // proxies' 401s (Pi calls them directly).
    ...(session === undefined
      ? {}
      : {
          onTokenRejected: (token: string, reason: string) =>
            void session.rejected("kobe.sandbox-wire", reason, token),
        }),
    ...(workspace === undefined ? {} : { workspace }),
    agentVersion,
    piVersion,
    home,
    identities,
    parentEnv: process.env,
    models,
    egress,
    toolEnvScript: egress?.envScript ?? (await toolEnvScript(checked)),
    mcp,
    toolsExtension: checked.toolsExtension,
    codemodeExtension: checked.codemodeExtension,
    exec,
    kernels,
    onExit: (code) => process.exit(code),
    ...(stateFolder === undefined ? {} : { stateFolder }),
  });
  process.on("exit", () => agent.killAll());
  // The pod is going away (deleted, evicted, drained): runs still active after the drain are
  // reported lost, so the server interrupts them (KOBE-444). The server's `shutdown` frame
  // (hibernation) drains and aborts instead.
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => void agent.terminate(SHUTDOWN_DEADLINE_MS));
  }
  agent.start();
  workspace?.start();
}

/** The state folder move's outcome in the agent's log (the server gets it in `hello`). */
function logStateFolder(report: StateFolderReport | undefined): void {
  if (report === undefined) return;
  const fields = {
    outcome: report.outcome,
    ...(report.code === undefined ? {} : { code: report.code }),
  };
  if (report.outcome === "moved") {
    logger.info(fields, "moved the sandbox folder /workspace/.kobe to /workspace/.kaiju");
  } else if (report.outcome === "removed_empty") {
    logger.info(fields, "removed the empty pre-rename folder /workspace/.kobe");
  } else if (report.outcome === "conflict") {
    logger.error(
      fields,
      "both /workspace/.kobe and /workspace/.kaiju hold data: left both as they are",
    );
  } else {
    logger.error(fields, "could not move /workspace/.kobe to /workspace/.kaiju: left it as it is");
  }
}

/**
 * The tool executor (KOBE-167), when switched on (`KAIJU_TOOL_EXECUTOR`, default on) and the image
 * has the kaiju-exec extension (`KAIJU_EXEC_EXTENSION`): every Pi's built-in tools then run in an
 * executor under its partner uid. Fails closed: asked for under Pi identities without the partner
 * groups (a pod spec from before KOBE-166), the agent does not start rather than quietly run the
 * tools in Pi; the extension is held to the same root-owned check as the others.
 */
async function toolExecutor(
  config: Config,
  identities: PiIdentities | undefined,
): Promise<AgentDeps["exec"]> {
  if (!config.toolExecutor) {
    logger.warn("KAIJU_TOOL_EXECUTOR is off: Pi runs its tools in its own process and uid");
    return undefined;
  }
  if (config.execExtension === undefined) {
    // In Kaiju's pods the server asked for it: an image that cannot provide it must not run quietly
    // without (skew between the server and the sandbox image).
    if (config.bootstrapTokenFile !== undefined) {
      throw new Error(
        "KAIJU_TOOL_EXECUTOR is on but this image has no kaiju-exec extension (KAIJU_EXEC_EXTENSION): " +
          "refusing to run the tools in Pi (set KAIJU_TOOL_EXECUTOR=false to allow it)",
      );
    }
    logger.warn("KAIJU_EXEC_EXTENSION not set: Pi runs its tools in its own process and uid");
    return undefined;
  }
  if (identities !== undefined && !identities.paired) {
    throw new Error(
      "KAIJU_TOOL_EXECUTOR is on but the pod gives the agent no partner (tool) uid groups " +
        "3000-3063: refusing to run the tools in Pi (set KAIJU_TOOL_EXECUTOR=false to allow it)",
    );
  }
  const extension = await checkExtensionFile(config.execExtension, "kaiju-exec");
  const executorEntry = fileURLToPath(new URL("./exec/executor/main.js", import.meta.url));
  await access(executorEntry, constants.R_OK).catch(() => {
    throw new Error(`tool executor program not found: ${executorEntry}`);
  });
  logger.info(
    { partnerUids: identities?.paired === true },
    "Pi's tools run in an executor under the partner uid",
  );
  return { extension, wiring: { executorEntry, nodeBin: process.execPath } };
}

/**
 * Thread kernels (KOBE-464, docs/specs/notebooks.md NB10), when the image has the bridge
 * (`KAIJU_KERNEL_BRIDGE`). The bridge gets the same root-owned check as the extensions: kernels run
 * it under their own uid, so sandbox code must not be able to change it.
 */
async function kernelManager(
  config: Config,
  identities: PiIdentities | undefined,
  home: string,
  egress: EgressWiring | undefined,
): Promise<KernelManager | undefined> {
  if (config.kernelBridge === undefined) return undefined;
  const bridge = await checkExtensionFile(config.kernelBridge, "kernel-bridge");
  logger.info({ maxKernels: config.maxKernels }, "notebook kernels available");
  return new KernelManager({
    launch: createKernelLauncher({
      python: config.kernelPython,
      bridge,
      workspaceDir: config.workspaceDir,
      home,
      parentEnv: process.env,
      identities,
      ...(egress === undefined
        ? {}
        : { egress: { wiring: egress, runtimeRoot: config.piRuntimeDir } }),
      onDiagnostic: (message) => logger.warn(message),
    }),
    maxKernels: config.maxKernels,
    idleMs: config.kernelIdleMs,
    log: (message, threadId) => logger.info({ thread_id: threadId }, message),
  });
}

/**
 * Pi identities (KOBE-71), when the pod asks for them (`KAIJU_PI_RUNAS`): the helper must work,
 * the pod must give the agent one identity group per Pi process, and Pi's runtime directories
 * must not be on the workspace volume (the agent's guard against a swapped workspace parent
 * relies on that, workspace/volume.ts). Any failure stops the agent (fail closed).
 */
async function piIdentities(config: Config): Promise<PiIdentities | undefined> {
  if (config.piRunAs === undefined) {
    // Kaiju's pods (bootstrap token) always ask for identities: never run them without.
    if (config.bootstrapTokenFile !== undefined) {
      throw new Error(
        "KAIJU_PI_RUNAS is required in a Kaiju sandbox pod (KAIJU_BOOTSTRAP_TOKEN_FILE set)",
      );
    }
    logger.warn("KAIJU_PI_RUNAS not set: Pi and its tools run as the agent's own uid");
    return undefined;
  }
  // The helper's start-up probe also proves a tool cannot ptrace or read the memory of its Pi
  // (it shares Pi's uid; kaiju-policy and the policy socket live in Pi): refused otherwise.
  const identities = await loadPiIdentities(config.piRunAs, config.maxPiProcesses);
  await mkdir(config.piRuntimeDir, { recursive: true, mode: 0o700 });
  // The workspace guard (workspace/volume.ts) tells files apart by device: what the agent alone
  // may reach (Pi runtime dirs, the bootstrap token) must be on other filesystems than /workspace.
  const workspace = await stat(config.workspaceDir);
  const private_ = [config.piRuntimeDir];
  // Skills (KOBE-82) are the agent's too: Pi uids read them, only the agent may write.
  if (config.skillsDir !== undefined) {
    await mkdir(config.skillsDir, { recursive: true, mode: 0o700 });
    private_.push(config.skillsDir);
  }
  if (config.bootstrapTokenFile !== undefined)
    private_.push(path.dirname(config.bootstrapTokenFile));
  for (const dir of private_) {
    if ((await stat(dir)).dev === workspace.dev) {
      throw new Error(
        `${dir} must be on another filesystem than the workspace (${config.workspaceDir})`,
      );
    }
  }
  logger.info({ identities: identities.size }, "Pi processes run under their own uids");
  return identities;
}

/**
 * Model gateway wiring (KOBE-41): only with a model gateway URL (the pod spec sets it when the
 * sandbox may reach models) and a session to trade tokens with (Kaiju's pods). The kaiju-models
 * file gets the same root-owned check as kaiju-policy; the keeper trades the first token now (on
 * the cold-start path, in parallel with the other startup work) and rotates it before expiry.
 */
async function modelWiring(
  config: ReturnType<typeof loadConfig>,
  session: SessionClient | undefined,
): Promise<ModelWiring | undefined> {
  if (config.modelGatewayUrl === undefined) return undefined;
  if (session === undefined) {
    logger.warn("KAIJU_MODEL_GATEWAY_URL set without a bootstrap token: models stay off");
    return undefined;
  }
  const extension = await checkExtensionFile(config.modelsExtension, "kaiju-models");
  const keeper = sessionTokenKeeper(session, "kobe.model-gateway", logger);
  await keeper.start();
  return { gatewayUrl: config.modelGatewayUrl, extension, tokens: keeper };
}

/**
 * The BASH_ENV script for Pi's tools when egress is not wired (KOBE-235): it also switches each
 * bash tool call to the shared HOME/TMPDIR (correctness, not security). Same root-owned check;
 * a missing or unsafe script (development outside the image) means tools keep Pi's own HOME.
 */
async function toolEnvScript(config: ReturnType<typeof loadConfig>): Promise<string | undefined> {
  try {
    return await checkExtensionFile(config.egressEnvScript, "egress-env");
  } catch (error) {
    logger.warn(
      { err: (error as Error).message },
      "tool env script unavailable: tools keep Pi's private HOME and TMPDIR",
    );
    return undefined;
  }
}

/**
 * Egress for Pi's tools (KOBE-39): only with the egress proxy URL and a session to trade tokens
 * with (Kaiju's pods). The BASH_ENV script gets the same root-owned check as the extensions: a
 * script the sandbox user could edit would run in every tool's shell.
 */
async function egressWiring(
  config: ReturnType<typeof loadConfig>,
  session: SessionClient | undefined,
): Promise<EgressWiring | undefined> {
  if (config.egressProxyUrl === undefined || session === undefined) return undefined;
  const envScript = await checkExtensionFile(config.egressEnvScript, "egress-env");
  const keeper = sessionTokenKeeper(session, "kobe.egress-proxy", logger);
  await keeper.start();
  return { proxyUrl: config.egressProxyUrl, noProxy: config.noProxy, envScript, tokens: keeper };
}

/**
 * MCP proxy access for Pi (KOBE-111): only with the proxy URL and a session to trade tokens with.
 * Nothing is read from disk: Pi's `mcp.json` is written per process from the run's effective
 * connectors, with the rotating `kobe.mcp-proxy` token as the only credential.
 */
function mcpWiring(
  config: ReturnType<typeof loadConfig>,
  session: SessionClient | undefined,
): Promise<McpWiring | undefined> {
  if (config.mcpProxyUrl === undefined || session === undefined) return Promise.resolve(undefined);
  const keeper = sessionTokenKeeper(session, "kobe.mcp-proxy", logger);
  return keeper.start().then(() => ({ proxyUrl: config.mcpProxyUrl as string, tokens: keeper }));
}

main().catch((error: unknown) => {
  logger.fatal({ err: error instanceof Error ? error.message : String(error) }, "startup failed");
  process.exitCode = error instanceof StateFolderStartError ? STATE_FOLDER_EXIT_CODE : 1;
});
