import {
  SYSTEM_ACTOR,
  eq,
  getMembership,
  lockLegalHolds,
  sql,
  teamStateIn,
  teams,
  users,
  VISIBLE_TEAM_STATES,
  withTeam,
  type KaijuDb,
  type TeamState,
} from "@kaiju/db";
import {
  countBackgroundFailure,
  ROOT_CONTEXT,
  recordSpan,
  runParentContext,
} from "@kaiju/telemetry";
import type { Logger } from "pino";
import { currentAuditContext } from "../audit/context.js";
import { recordAudit, recordAuditAfter } from "../audit/record.js";
import { appendRunEventsInTx, withAppendTx } from "../event-stream/append.js";
import { IsolationRuntimeMissingError } from "../isolation/gate.js";
import { logger as rootLogger } from "../logger.js";
import type { TeamRef } from "../sandbox/manifests.js";
import type { PodTermination } from "../sandbox/pod-termination.js";
import { workspacePvcName, type SandboxProvider } from "../sandbox/provider.js";
import { notifyHintInTx } from "../sandbox-wire/bus.js";
import { SandboxWakeError, type SandboxTarget, type SandboxWaker } from "../sandbox-wire/types.js";
import { resolveIdleMinutes, TEAM_IDLE_MINUTES } from "./idle.js";
import {
  ensureReady,
  REMEDY,
  WORKSPACE_NOT_ACTIVE_MESSAGE,
  WORKSPACE_REBUILDING_MESSAGE,
  type ReadyProvider,
} from "./ready.js";
import { wakeSpans, type TimingSpan } from "./timing.js";
import { completeRebuild, unfinishedRebuilds } from "./rebuild.js";
import { observeVolume } from "./volume-verdict.js";
import {
  forgetReclaimedSandbox,
  lockReclaimable,
  reclaimCandidates,
  type ReclaimSettings,
} from "./reclaim.js";
import {
  beginWake,
  forgetSandboxIdentity,
  idleCandidates,
  lockIfIdle,
  markHibernated,
  recordSandboxIdentity,
} from "./store.js";
import { kaijuMetrics } from "@kaiju/telemetry";

/** Cold-start spans (KOBE-525) in the trace of the first run that waited for the wake. */
function recordWakeSpans(spans: readonly TimingSpan[], runId: string | undefined): void {
  const parent = runId === undefined ? ROOT_CONTEXT : runParentContext(runId);
  for (const span of spans) {
    recordSpan(span.name, {
      startTime: span.startMs,
      endTime: span.endMs,
      attributes: span.attributes,
      parent,
    });
  }
}

/**
 * Sandbox hibernation and wake (KOBE-25, spec D14).
 *
 * - **Wake** (the KOBE-24 `SandboxWaker` seam; the router calls it when a command finds no live
 *   connection): the `sandboxes` row becomes `running` with fresh activity under its lock, then the
 *   provider creates or resumes the sandbox through the isolation gate. Concurrent wakes of one
 *   sandbox share one call per process; across replicas the Sandbox's resourceVersion makes the
 *   resume happen once.
 * - **Hibernate**: every replica sweeps periodically; a sandbox idle for its team's idle time, with
 *   no queued/active run and no command in flight, is suspended *while its row is locked*, its
 *   connection row closed and its holder told to close the socket `hibernating`, in one
 *   transaction. A wake or command that comes meanwhile waits for that lock, then sees the sandbox
 *   hibernated and wakes it — so wake racing hibernate always ends awake, and a run is never
 *   started on a pod on its way out.
 */

export type LifecycleProvider = Pick<SandboxProvider, "wakeSandbox" | "hibernateSandbox"> &
  Partial<ReadyProvider> &
  Partial<
    Pick<SandboxProvider, "destroySandbox" | "deleteVolume" | "discardLostVolume" | "volumeHealth">
  >;

export interface LifecycleOptions {
  readonly db: KaijuDb;
  readonly provider: LifecycleProvider;
  /** Site default idle minutes (Helm `sandbox.hibernation.idleMinutes`, D14: 15). */
  readonly idleMinutes: number;
  /** Most sandboxes one sweep hibernates per team (spreads Kubernetes writes). */
  readonly batchPerTeam?: number;
  /**
   * Called when a wake finds the member's sandbox offboarded (KOBE-28): drops the old retained
   * volume so the wake can start a new sandbox. False refuses the wake (legal hold). Without it
   * an offboarded sandbox is never woken.
   */
  readonly reinstate?: (target: SandboxTarget) => Promise<boolean>;
  /**
   * Dormant-volume reclaim (KOBE-733, `reclaim.ts`); absent (the default): hibernated volumes are
   * kept for ever and no sync proof is asked for.
   */
  readonly reclaim?: ReclaimSettings;
  /**
   * KOBE-739 `sandbox.volumeLoss.graceMinutes`: how long this server must have seen a volume's
   * node down before a wake reports the volume lost (default 30).
   */
  readonly volumeLossGraceMinutes?: number;
  readonly log?: Logger;
}

export interface LifecycleMetrics {
  hibernated: number;
  woken: number;
  wakeFailures: number;
  /** Wakes that failed because the pod was not Ready within the wake timeout (KOBE-192). */
  stalledWakes: number;
  /** Wakes that replaced an ended (evicted, killed) pod (KOBE-636). */
  restarted: number;
  /** Dormant volumes reclaimed (KOBE-733). */
  reclaimed: number;
  /** Latest wake durations (ms), newest last; bounded. */
  readonly wakeMs: number[];
}

export interface HibernateResult {
  readonly hibernated: { readonly teamId: string; readonly userId: string }[];
  /** Dormant volumes reclaimed in this sweep (KOBE-733; empty while reclaim is off). */
  readonly reclaimed: { readonly teamId: string; readonly userId: string }[];
  readonly failedTeams: number;
}

export interface SandboxLifecycle {
  readonly waker: SandboxWaker;
  /** One hibernation sweep over every team now. */
  sweep(): Promise<HibernateResult>;
  /**
   * Hibernates one sandbox now if it is not busy (operators, the cold-start harness); `force`
   * skips only the idle-time check, never the busy checks. True when it was hibernated.
   */
  hibernate(target: SandboxTarget, options?: { readonly force?: boolean }): Promise<boolean>;
  /** Runs `sweep` every `everyMs` (jittered); returns a stop function. */
  start(everyMs: number): () => void;
  metrics(): LifecycleMetrics;
}

const WAKE_SAMPLES = 64;

type WakingReason =
  "hibernated" | "first_start" | "restarted_out_of_space" | "restarted_out_of_memory" | "restarted";

/** What the member is told while an ended pod is replaced (KOBE-636), by its cause. */
const RESTART_REASON: Readonly<Record<PodTermination["cause"], WakingReason>> = {
  out_of_space: "restarted_out_of_space",
  out_of_memory: "restarted_out_of_memory",
  stopped: "restarted",
};

interface InflightWake {
  readonly runs: Set<string>;
  /** undefined: not known yet; null: nothing to announce. */
  reason: WakingReason | null | undefined;
  promise: Promise<void>;
}

export function createSandboxLifecycle(options: LifecycleOptions): SandboxLifecycle {
  const { db, provider } = options;
  const log = options.log ?? rootLogger.child({ component: "sandbox-lifecycle" });
  const batch = options.batchPerTeam ?? 20;
  const metrics: LifecycleMetrics = {
    hibernated: 0,
    woken: 0,
    wakeFailures: 0,
    stalledWakes: 0,
    restarted: 0,
    reclaimed: 0,
    wakeMs: [],
  };
  /** One wake per sandbox per process; runs that joined it get its `sandbox.waking` too. */
  const inflight = new Map<string, InflightWake>();

  const teamRef = async (
    teamId: string,
  ): Promise<TeamRef & { settings: unknown; state: TeamState }> => {
    const [team] = await db
      .select({ id: teams.id, slug: teams.slug, settings: teams.settings, state: teams.state })
      .from(teams)
      .where(eq(teams.id, teamId));
    if (!team) throw new SandboxWakeError("sandbox_unavailable", "the team no longer exists");
    return team;
  };

  /** Only an active member's sandbox is woken (the wire refuses anyone else's connection too). */
  const assertAllowed = async (target: SandboxTarget): Promise<void> => {
    const [account] = await db
      .select({ deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(eq(users.id, target.userId));
    const member =
      account?.deactivatedAt === null && (await getMembership(db, target.teamId, target.userId));
    if (!member) {
      throw new SandboxWakeError(
        "sandbox_unavailable",
        "the user may not use a sandbox in this team",
      );
    }
  };

  /**
   * `sandbox.waking` on a run that waits for this wake (D14: the UI shows "Waking your
   * workspace…" at once). Only while the run is `running`; never fails the wake.
   */
  const announce = async (
    target: SandboxTarget,
    runId: string,
    reason: WakingReason,
  ): Promise<void> => {
    try {
      await withAppendTx(db, target.teamId, async (tx) => {
        const run = await tx.execute<{ status: string }>(sql`
          SELECT status FROM runs WHERE team_id = ${target.teamId} AND id = ${runId}`);
        if (run.rows[0]?.status !== "running") return;
        await appendRunEventsInTx(tx, target.teamId, runId, [
          { type: "sandbox.waking", payload: { reason } },
        ]);
      });
    } catch (err) {
      log.warn({ err, run_id: runId }, "could not append sandbox.waking");
    }
  };

  /**
   * The pod must be Ready (KOBE-192). Not Ready after a definite signal or the wake budget: the
   * run fails `workspace_unavailable` (no cluster detail) and site admins get the reason in the
   * audit log (`sandbox.wake_stalled`) and the server log.
   */
  const waitUntilReady = async (
    team: TeamRef,
    target: SandboxTarget,
    since: number,
  ): Promise<void> => {
    const { awaitReady } = provider;
    if (!awaitReady) return;
    await ensureReady({
      provider: { awaitReady },
      team,
      userId: target.userId,
      since,
      log,
      // KOBE-739: a node down counts as lost only after this server saw it down for the grace.
      nodeDownIsLost: async (stall) => {
        if (!stall.volume) return false;
        const health = stall.volume;
        const verdict = await withTeam(db, target.teamId, (tx) =>
          observeVolume(tx, target, health, options.volumeLossGraceMinutes ?? 30),
        );
        return verdict.state === "lost";
      },
      onStalled: ({ sandboxId, stall }) => {
        metrics.stalledWakes += 1;
        return recordAuditAfter(db, {
          action: "sandbox.wake_stalled",
          actor: SYSTEM_ACTOR,
          target: {
            teamId: target.teamId,
            userId: target.userId,
            sandboxId,
            cause: stall.cause,
            detail: `${stall.detail} | ${REMEDY[stall.cause]}`,
          },
        });
      },
    });
  };

  /**
   * The wake replaced an ended pod (KOBE-636; audited by the provider as `sandbox.restarted`): log
   * the kubelet's reason for admins and tell the waiting runs why in plain words.
   */
  const announceRestart = async (
    target: SandboxTarget,
    sandboxId: string,
    entry: InflightWake,
    ended: PodTermination,
  ): Promise<void> => {
    metrics.restarted += 1;
    log.warn(
      {
        team_id: target.teamId,
        user_id: target.userId,
        sandbox_id: sandboxId,
        cause: ended.cause,
        pod_phase: ended.phase,
        pod_reason: ended.reason,
        pod_message: ended.message,
      },
      "sandbox pod had ended: replaced it",
    );
    const reason = RESTART_REASON[ended.cause];
    entry.reason = reason;
    await Promise.all([...entry.runs].map((runId) => announce(target, runId, reason)));
  };

  const wakeOnce = async (target: SandboxTarget, entry: InflightWake): Promise<void> => {
    const started = Date.now();
    await assertAllowed(target);
    const team = await teamRef(target.teamId);
    // Nothing starts in a Workspace in deletion (KOBE-789, §5.9): its sandboxes stay hibernated
    // during the grace period, and a wake must never re-create objects after the teardown.
    if (team.state !== "active") {
      throw new SandboxWakeError("workspace_not_active", WORKSPACE_NOT_ACTIVE_MESSAGE);
    }
    let previous = await beginWake(db, target);
    if (previous === "destroyed" && options.reinstate && (await options.reinstate(target))) {
      previous = await beginWake(db, target);
    }
    if (previous === "destroyed") {
      throw new SandboxWakeError("sandbox_unavailable", "this sandbox was offboarded");
    }
    if (previous === "rebuilding") {
      throw new SandboxWakeError("workspace_rebuilding", WORKSPACE_REBUILDING_MESSAGE);
    }
    // No row: never started through Kaiju; hibernated: a resume. A `running` row whose sandbox is
    // merely disconnected (pod restarting) is not announced. (`rebuild`, a lost volume, is the
    // wire's: KOBE-24 restores the session.)
    entry.reason =
      previous === undefined ? "first_start" : previous === "hibernated" ? "hibernated" : null;
    if (entry.reason) {
      const reason = entry.reason;
      await Promise.all([...entry.runs].map((runId) => announce(target, runId, reason)));
    }
    let result;
    try {
      result = await provider.wakeSandbox(team, target.userId);
    } catch (err) {
      if (err instanceof IsolationRuntimeMissingError) {
        throw new SandboxWakeError(
          "isolation_runtime_missing",
          "Agent sandboxes are unavailable: no verified isolation runtime",
        );
      }
      throw err;
    }
    const { handle, resumed } = result;
    if (result.replaced) await announceRestart(target, handle.sandboxId, entry, result.replaced);
    const claimedMs = Date.now();
    await waitUntilReady(team, target, started);
    recordWakeSpans(
      wakeSpans({
        startMs: started,
        claimedMs,
        readyMs: Date.now(),
        reason: entry.reason,
        resumed,
      }),
      [...entry.runs][0],
    );
    // sandbox.woken is recorded by the provider when its resume patch is committed.
    await withTeam(db, target.teamId, (tx) =>
      recordSandboxIdentity(tx, target, handle.sandboxId, workspacePvcName(handle.sandboxName)),
    );
    const ms = Date.now() - started;
    if (resumed) {
      kaijuMetrics.sandboxWakes.inc({ outcome: "ok" });
      kaijuMetrics.sandboxWakeDuration.observe({}, ms / 1000);
      metrics.woken += 1;
      metrics.wakeMs.push(ms);
      if (metrics.wakeMs.length > WAKE_SAMPLES) metrics.wakeMs.shift();
    }
    log.info(
      {
        team_id: target.teamId,
        sandbox_id: handle.sandboxId,
        resumed,
        previous,
        ms,
        claim_ms: claimedMs - started,
      },
      resumed ? "sandbox woken" : "sandbox ensured",
    );
  };

  const waker: SandboxWaker = {
    wake(target, context) {
      const key = `${target.teamId}:${target.userId}`;
      const running = inflight.get(key);
      if (running) {
        // Joined a wake in progress: announce to this run too (now, or once the reason is known).
        if (context?.runId && !running.runs.has(context.runId)) {
          running.runs.add(context.runId);
          if (running.reason) void announce(target, context.runId, running.reason);
        }
        return running.promise;
      }
      const entry: InflightWake = {
        runs: new Set(context?.runId ? [context.runId] : []),
        reason: undefined,
        promise: Promise.resolve(),
      };
      entry.promise = wakeOnce(target, entry)
        .catch((err: unknown) => {
          metrics.wakeFailures += 1;
          kaijuMetrics.sandboxWakes.inc({ outcome: "failed" });
          throw err;
        })
        .finally(() => inflight.delete(key));
      inflight.set(key, entry);
      return entry.promise;
    },
  };

  /**
   * Reclaims one dormant volume (KOBE-733) under the row lock and the legal-hold lock: Kubernetes
   * first (claim, pod, then the volume), then the row forgets the sandbox. A failed delete rolls the
   * row back; the next sweep tries again (deletes are idempotent).
   */
  const reclaimOne = async (
    team: TeamRef,
    target: SandboxTarget,
    reclaim: ReclaimSettings,
  ): Promise<boolean> => {
    const { destroySandbox, deleteVolume } = provider;
    if (!destroySandbox || !deleteVolume) return false;
    return withTeam(db, target.teamId, async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL lock_timeout = '5s'`));
      await lockLegalHolds(tx);
      const locked = await lockReclaimable(tx, target, reclaim.dormantDays);
      if (!locked) return false;
      await destroySandbox(team, target.userId, { retainVolume: false });
      // The volume normally goes with its Sandbox (owner reference); delete it by name as well.
      if (locked.pvc) {
        await deleteVolume(team, locked.pvc).catch((err: unknown) =>
          log.warn({ err, team_id: target.teamId }, "reclaim: volume delete failed; left to GC"),
        );
      }
      // The hold and row locks are not kept while the volume terminates: a wake that comes now
      // waits for it in the provider before creating the new claim (KOBE-733).
      await forgetReclaimedSandbox(tx, target);
      await tx.execute(sql.raw(`SET LOCAL lock_timeout = '0'`));
      await recordAudit(tx, {
        action: "sandbox.volume_reclaimed",
        actor: SYSTEM_ACTOR,
        teamId: target.teamId,
        target: {
          sandboxId: locked.sandboxId,
          userId: target.userId,
          dormantDays: reclaim.dormantDays,
        },
      });
      return true;
    });
  };

  /** One team's dormant volumes past the period, oldest first (KOBE-733). */
  const reclaimTeam = async (team: TeamRef): Promise<HibernateResult["reclaimed"]> => {
    const { reclaim } = options;
    if (!reclaim) return [];
    const done: HibernateResult["reclaimed"][number][] = [];
    const candidates = await withTeam(db, team.id, (tx) =>
      reclaimCandidates(tx, team.id, reclaim.dormantDays, reclaim.batchPerTeam ?? 10),
    );
    for (const userId of candidates) {
      const target = { teamId: team.id, userId };
      if (await reclaimOne(team, target, reclaim)) {
        metrics.reclaimed += 1;
        done.push(target);
        log.info(
          { team_id: team.id, dormant_days: reclaim.dormantDays },
          "dormant volume reclaimed",
        );
      }
    }
    return done;
  };

  /** KOBE-739: confirmed rebuilds whose cleanup failed are finished here (idempotent). */
  const finishRebuilds = async (team: TeamRef): Promise<void> => {
    const { discardLostVolume } = provider;
    if (!discardLostVolume) return;
    const users = await withTeam(db, team.id, (tx) => unfinishedRebuilds(tx, team.id));
    for (const userId of users) {
      const done = await completeRebuild(db, { discardLostVolume }, team, userId, log);
      log.info({ team_id: team.id, outcome: done }, "unfinished workspace rebuild retried");
    }
  };

  /**
   * KOBE-739 (review g72-2): rows whose volume's node was seen down are observed again every
   * sweep, so the "down since" clock is cleared when the node is back and kept continuous while
   * it stays down (`volume-verdict.ts`). A read error observes nothing.
   */
  const reobserveDownNodes = async (team: TeamRef): Promise<void> => {
    const { volumeHealth } = provider;
    if (!volumeHealth) return;
    const users = await withTeam(db, team.id, async (tx) => {
      const res = await tx.execute<{ user_id: string }>(sql`
        SELECT user_id FROM sandboxes
         WHERE team_id = ${team.id} AND volume_lost_since IS NOT NULL
           AND rebuild_started_at IS NULL
         ORDER BY volume_lost_seen_at NULLS FIRST
         LIMIT 20`);
      return res.rows.map((r) => r.user_id);
    });
    for (const userId of users) {
      const health = await volumeHealth(team, userId).catch(() => undefined);
      if (!health) continue;
      await withTeam(db, team.id, (tx) =>
        observeVolume(
          tx,
          { teamId: team.id, userId },
          health,
          options.volumeLossGraceMinutes ?? 30,
        ),
      );
    }
  };

  const hibernateOne = async (
    team: TeamRef,
    target: SandboxTarget,
    idleMinutes: number,
    force: boolean,
  ): Promise<boolean> => {
    const done = await withTeam(db, target.teamId, async (tx) => {
      const locked = await lockIfIdle(tx, target, idleMinutes, force);
      // No claim recorded yet (its wake failed half-way): nothing known to suspend; the next wake
      // records it and a later sweep hibernates it.
      if (!locked?.sandboxId) return false;
      const sandboxId = locked.sandboxId;
      // Kubernetes first, under the lock: a rollback (commit failure) leaves the row `running`
      // and the next command finds no connection and resumes the sandbox.
      const outcome = await provider.hibernateSandbox(team, target.userId, sandboxId);
      if (outcome === "not_found") {
        // The claim is gone or was recreated (offboarding, isolation enforcement): nothing was
        // suspended. Forget the stale id; the next wake records the current sandbox.
        await forgetSandboxIdentity(tx, target, sandboxId);
        log.warn({ team_id: target.teamId, sandbox_id: sandboxId }, "hibernate: no such sandbox");
        return false;
      }
      const connection = await markHibernated(tx, target);
      if (connection) await notifyHintInTx(tx, { kind: "hib", id: connection });
      // `already_suspended`: a previous hibernation whose commit failed; record the state only.
      if (outcome === "suspended") {
        await recordAudit(tx, {
          action: "sandbox.hibernated",
          actor: currentAuditContext()?.actor ?? SYSTEM_ACTOR,
          teamId: target.teamId,
          target: {
            sandboxId,
            userId: target.userId,
            idleMinutes,
            trigger: force ? "operator" : "idle",
          },
        });
      }
      return true;
    });
    if (done) {
      metrics.hibernated += 1;
      kaijuMetrics.sandboxHibernations.inc({ reason: force ? "operator" : "idle" });
      log.info({ team_id: target.teamId, idle_minutes: idleMinutes, force }, "sandbox hibernated");
    }
    return done;
  };

  const sweep = async (): Promise<HibernateResult> => {
    const hibernated: HibernateResult["hibernated"] = [];
    const reclaimed: HibernateResult["reclaimed"][number][] = [];
    let failedTeams = 0;
    // Pending deletion too, but only to hibernate (the safe direction, KOBE-789): nothing is
    // reclaimed, rebuilt or re-observed in a Workspace that is read-only.
    const all = await db
      .select({ id: teams.id, slug: teams.slug, settings: teams.settings, state: teams.state })
      .from(teams)
      .where(teamStateIn(VISIBLE_TEAM_STATES));
    for (const team of all) {
      try {
        const idle = resolveIdleMinutes(team.settings[TEAM_IDLE_MINUTES], options.idleMinutes);
        const candidates = await withTeam(db, team.id, (tx) =>
          idleCandidates(tx, team.id, idle, batch),
        );
        for (const c of candidates) {
          const target = { teamId: team.id, userId: c.userId };
          if (await hibernateOne(team, target, idle, false)) hibernated.push(target);
        }
        if (team.state !== "active") continue;
        reclaimed.push(...(await reclaimTeam(team)));
        await finishRebuilds(team);
        await reobserveDownNodes(team);
      } catch (err) {
        failedTeams += 1;
        log.error({ err, team_id: team.id }, "hibernation sweep failed for a team");
      }
    }
    return { hibernated, reclaimed, failedTeams };
  };

  return {
    waker,
    sweep,
    async hibernate(target, opts) {
      const team = await teamRef(target.teamId);
      const idle = resolveIdleMinutes(
        team.settings && (team.settings as Record<string, unknown>)[TEAM_IDLE_MINUTES],
        options.idleMinutes,
      );
      return hibernateOne(team, target, idle, opts?.force === true);
    },
    start(everyMs) {
      let timer: NodeJS.Timeout | undefined;
      let stopped = false;
      const schedule = () => {
        if (stopped) return;
        timer = setTimeout(
          () => {
            sweep()
              .catch((err: unknown) => {
                countBackgroundFailure("hibernation");
                log.error({ err }, "hibernation sweep failed");
              })
              .finally(schedule);
          },
          everyMs * (0.5 + Math.random()),
        );
        timer.unref();
      };
      schedule();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      };
    },
    metrics: () => ({ ...metrics, wakeMs: [...metrics.wakeMs] }),
  };
}

/**
 * A waker that delegates to one set later: the wire is built before the sandbox provider exists
 * (startup/server.ts). Until then (or without sandboxes configured) wakes fail as unavailable.
 */
export function createDeferredWaker(): SandboxWaker & { set(waker: SandboxWaker): void } {
  let target: SandboxWaker | undefined;
  return {
    set(waker) {
      target = waker;
    },
    wake(t, context) {
      if (!target) {
        return Promise.reject(
          new SandboxWakeError(
            "sandbox_unavailable",
            "sandboxes are not configured on this server",
          ),
        );
      }
      return target.wake(t, context);
    },
  };
}
