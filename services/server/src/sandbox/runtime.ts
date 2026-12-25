import { countBackgroundFailure } from "@kaiju/telemetry";
import { SYSTEM_ACTOR, teamsInStates, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import { currentAuditContext } from "../audit/context.js";
import { recordAuditAfter, type ServerAuditEvent } from "../audit/record.js";
import type { IsolationGate } from "../isolation/gate.js";
import {
  loadSandboxConfig,
  loadSandboxSettings,
  type SandboxSettings,
  type SessionKeys,
  type SessionVerifyKeySets,
} from "./config.js";
import { namesOf } from "./constants.js";
import { createKubeClient, type KubeClient } from "./kube.js";
import { logger } from "../logger.js";
import type { ReconcileLock } from "./reconcile-lock.js";
import type { TeamReconcileSummary } from "./team-reconcile.js";
import { createSandboxProvider, type ReconcileResult, type SandboxProvider } from "./provider.js";

export const RECONCILE_INTERVAL_MS = 60_000;

export interface SandboxRuntime {
  /** Runs the isolation reconciler now and every minute; returns a stop function. */
  startReconciler(onResult: (result: ReconcileResult) => void): () => void;
  /**
   * Reconciles every team namespace now and every `intervalMs` (0: only now); one replica at a
   * time under `lock`. Returns a stop function.
   */
  startTeamReconciler(options: {
    readonly lock: ReconcileLock;
    readonly intervalMs: number;
    readonly onSummary?: (summary: TeamReconcileSummary) => void;
  }): () => void;
  readonly provider: SandboxProvider;
  /** The Kubernetes client the provider uses (Orbit evals create Jobs through it, KOBE-93). */
  readonly kube: KubeClient;
  readonly sessionKeys: SessionKeys;
  /** Public keys the server checks sandbox-wire and MCP tokens with (KOBE-513 rotation). */
  readonly sessionVerifyKeys: SessionVerifyKeySets;
  readonly settings: SandboxSettings;
}

/** The provider without session keys: enough to wake and create sandboxes (the scheduler). */
export type SandboxProviderRuntime = Omit<SandboxRuntime, "sessionKeys" | "sessionVerifyKeys">;

/**
 * The sandbox provider wired to the in-cluster API, or undefined when the chart did not configure
 * sandboxes (KAIJU_SANDBOX_CONFIG unset). Invalid configuration throws (fail fast at startup).
 */
export function createSandboxRuntime(
  env: Readonly<Record<string, string | undefined>>,
  isolation: Pick<IsolationGate, "require">,
  /** Audit log (sandbox.created/destroyed); without it the events are not recorded. */
  db?: KaijuDb,
): SandboxRuntime | undefined;
/**
 * `providerOnly` (the scheduler, KOBE-174): no session keys are read or required. Tokens are
 * signed only on the server's sandbox listener and wire, never by the process that wakes sandboxes.
 */
export function createSandboxRuntime(
  env: Readonly<Record<string, string | undefined>>,
  isolation: Pick<IsolationGate, "require">,
  db: KaijuDb | undefined,
  options: { readonly providerOnly: true },
): SandboxProviderRuntime | undefined;
export function createSandboxRuntime(
  env: Readonly<Record<string, string | undefined>>,
  isolation: Pick<IsolationGate, "require">,
  db?: KaijuDb,
  options?: { readonly providerOnly: boolean },
): SandboxRuntime | SandboxProviderRuntime | undefined {
  const config = options?.providerOnly ? providerOnlyConfig(env) : loadSandboxConfig(env);
  if (!config) return undefined;
  const runtimeClassName = env.KAIJU_RUNTIME_CLASS?.trim();
  const kube = createKubeClient(namesOf(config.settings).fieldManager);
  const provider = createSandboxProvider({
    kube,
    isolation,
    settings: config.settings,
    ...(runtimeClassName ? { runtimeClassName } : {}),
    ...(db
      ? {
          // No transaction of ours to join (the action is a Kubernetes write): recorded after it,
          // as the signed-in user of the current request, else as the platform.
          audit: (event) =>
            recordAuditAfter(db, {
              ...event,
              actor: currentAuditContext()?.actor ?? SYSTEM_ACTOR,
            } as ServerAuditEvent),
          // KOBE-789: no team setup or reconcile for a Workspace in deletion.
          activeTeams: (ids: readonly string[]) => teamsInStates(db, ids, WORKING_TEAM_STATES),
        }
      : {}),
  });
  return {
    provider,
    kube,
    startReconciler(onResult) {
      let running = false;
      const run = () => {
        if (running) return;
        running = true;
        provider
          .reconcileIsolation()
          .then(onResult, (err: unknown) => {
            countBackgroundFailure("pod-reconciler");
            logger.warn({ err }, "sandbox isolation reconcile failed");
          })
          .finally(() => {
            running = false;
          });
      };
      run();
      const timer = setInterval(run, RECONCILE_INTERVAL_MS);
      timer.unref();
      return () => clearInterval(timer);
    },
    startTeamReconciler({ lock, intervalMs, onSummary }) {
      let running = false;
      const run = () => {
        if (running) return;
        running = true;
        lock
          .runExclusive(() => provider.reconcileTeams())
          .then((outcome) => {
            if (!outcome.ran)
              return logger.debug("team namespace reconcile: another replica runs it");
            onSummary?.(outcome.value);
          })
          .catch((err: unknown) => {
            countBackgroundFailure("team-reconcile");
            logger.warn({ err }, "team namespace reconcile failed");
          })
          .finally(() => {
            running = false;
          });
      };
      run();
      const timer = intervalMs > 0 ? setInterval(run, intervalMs) : undefined;
      timer?.unref();
      return () => clearInterval(timer);
    },
    ...(config.sessionKeys
      ? { sessionKeys: config.sessionKeys, sessionVerifyKeys: config.sessionVerifyKeys }
      : {}),
    settings: config.settings,
  } as SandboxRuntime;
}

function providerOnlyConfig(env: Readonly<Record<string, string | undefined>>) {
  const settings = loadSandboxSettings(env);
  return settings ? { settings, sessionKeys: undefined, sessionVerifyKeys: undefined } : undefined;
}
