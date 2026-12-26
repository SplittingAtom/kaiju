import { countBackgroundFailure } from "@kaiju/telemetry";
import {
  ACTIVE_RUN_STATUSES,
  EGRESS_BLOCKED_CHANNEL,
  EGRESS_BLOCKED_EVENT_KIND,
  events,
  inArray,
  normalizeHost,
  runs,
  sandboxRunLeases,
  sql,
  teams,
  teamStateIn,
  WORKING_TEAM_STATES,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { EGRESS_BLOCKED_REASONS, type EgressBlockedReason } from "@kaiju/protocol";
import { z } from "zod";
import { appendRunEventsInTx, withAppendTx } from "../event-stream/append.js";
import { logger as rootLogger } from "../logger.js";
import { createListenClient, type ListenClient } from "../pg-listen.js";

/**
 * Turns the egress proxy's blocked attempts into `egress.blocked` run events (spec D28, §6.2).
 *
 * The proxy records a pending `events` row (kind `egress.blocked`) in the sandbox's team and
 * NOTIFYs `<team_id>:<event_id>`. The attempt belongs to the active runs leased to that sandbox
 * (`sandbox_run_leases`, KOBE-24: the wire's authority on which run runs where, written when the
 * run's start is delivered); a thread hint from the proxy credentials narrows it to one of them. Every replica listens; `FOR UPDATE SKIP LOCKED` makes each
 * event processed exactly once, and a periodic sweep picks up anything whose hint was missed.
 * Attempts with no active run are marked processed (nothing to show; KOBE-39's request-access flow
 * starts from the thread).
 */
const refSchema = z.object({
  sandbox_id: z.uuid(),
  user_id: z.uuid(),
  domain: z.string().min(1).max(253),
  request_access: z.boolean(),
  /** The proxy's reason (any string; older proxies' rows may predate it). */
  reason: z.string().max(64).optional(),
  thread_id: z.uuid().optional(),
});

const FIXABLE: ReadonlySet<string> = new Set(EGRESS_BLOCKED_REASONS);

/**
 * The event's `reason` and `request_access` (KOBE-602, EA1). A request can fix every reason in
 * {@link EGRESS_BLOCKED_REASONS} when the target is a host name (not an IP literal), so Request
 * access is offered for those even when an older proxy reported `request_access: false` for a host
 * outside the ceiling; a row without a reason keeps the proxy's flag.
 */
export function blockedPayload(ref: {
  readonly domain: string;
  readonly request_access: boolean;
  readonly reason?: string | undefined;
}): { domain: string; request_access: boolean; reason?: EgressBlockedReason } {
  const reason =
    ref.reason !== undefined && FIXABLE.has(ref.reason)
      ? (ref.reason as EgressBlockedReason)
      : undefined;
  const fixable = reason !== undefined && normalizeHost(ref.domain) !== null;
  return {
    domain: ref.domain,
    request_access: ref.request_access || fixable,
    ...(reason === undefined ? {} : { reason }),
  };
}

/** Runs one blocked attempt is shown on, at most. */
const MAX_RUNS_PER_EVENT = 8;
const BATCH = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Processes the team's pending egress.blocked events; returns how many it handled. */
export async function relayBlockedEvents(db: KaijuDb, teamId: string): Promise<number> {
  return withAppendTx(db, teamId, async (tx) => {
    const pending = await tx
      .select()
      .from(events)
      .where(
        sql`${events.teamId} = ${teamId} AND ${events.kind} = ${EGRESS_BLOCKED_EVENT_KIND} AND ${events.status} = 'pending'`,
      )
      .orderBy(events.createdAt)
      .limit(BATCH)
      .for("update", { skipLocked: true });
    for (const event of pending) {
      const ref = refSchema.safeParse(event.ref);
      const runIds = ref.success ? await appendToActiveRuns(tx, teamId, ref.data) : [];
      await tx
        .update(events)
        .set({
          status: ref.success ? "processed" : "failed",
          ref: { ...event.ref, run_ids: runIds },
        })
        .where(sql`${events.teamId} = ${teamId} AND ${events.id} = ${event.id}`);
    }
    return pending.length;
  });
}

async function appendToActiveRuns(
  tx: KaijuTx,
  teamId: string,
  ref: z.infer<typeof refSchema>,
): Promise<string[]> {
  const active = await tx
    .select({ runId: runs.id, threadId: runs.threadId })
    .from(sandboxRunLeases)
    .innerJoin(
      runs,
      sql`${runs.teamId} = ${sandboxRunLeases.teamId} AND ${runs.id} = ${sandboxRunLeases.runId}`,
    )
    .where(
      sql`${sandboxRunLeases.teamId} = ${teamId} AND ${sandboxRunLeases.sandboxId} = ${ref.sandbox_id}
        AND ${sandboxRunLeases.userId} = ${ref.user_id} AND ${inArray(runs.status, [...ACTIVE_RUN_STATUSES])}`,
    )
    .orderBy(runs.startedAt)
    .limit(MAX_RUNS_PER_EVENT);
  const hinted = active.filter((r) => r.threadId === ref.thread_id);
  // A member's notebook run (KOBE-464, NB17) has no lease: its kernel's attempts name its thread,
  // and they are shown on that run (the member's own, in their own thread).
  const notebook = hinted.length > 0 ? [] : await activeNotebookRun(tx, teamId, ref);
  const targets = hinted.length > 0 ? hinted : notebook.length > 0 ? notebook : active;
  for (const { runId } of targets) {
    await appendRunEventsInTx(tx, teamId, runId, [
      {
        type: "egress.blocked",
        payload: blockedPayload(ref),
      },
    ]);
  }
  return targets.map((t) => t.runId);
}

async function activeNotebookRun(
  tx: KaijuTx,
  teamId: string,
  ref: z.infer<typeof refSchema>,
): Promise<{ runId: string; threadId: string }[]> {
  if (ref.thread_id === undefined) return [];
  const res = await tx.execute<{ id: string; thread_id: string }>(sql`
    SELECT r.id, r.thread_id FROM runs r
      JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${teamId} AND t.team_id = ${teamId} AND r.thread_id = ${ref.thread_id}
       AND t.owner_user_id = ${ref.user_id} AND r.kind = 'notebook' AND r.status = 'running'
     LIMIT 1`);
  return res.rows.map((r) => ({ runId: r.id, threadId: r.thread_id }));
}

export interface BlockedRelayOptions {
  readonly db: KaijuDb;
  /** The process's shared LISTEN connection (KOBE-704); never closed here. */
  readonly listen?: ListenClient;
  /** Without `listen`: app-role URL of a LISTEN connection of the relay's own (tests). */
  readonly connectionString?: string;
  readonly sweepMs?: number;
}

export class EgressBlockedRelay {
  private owned: ListenClient | undefined;
  private unlisten: (() => void) | undefined;
  private sweepTimer: NodeJS.Timeout | undefined;
  private closed = false;
  private readonly busy = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();
  private readonly log = rootLogger.child({ component: "egress-blocked-relay" });

  constructor(private readonly options: BlockedRelayOptions) {}

  start(): void {
    this.listen();
    this.sweepTimer = setInterval(() => void this.sweep(), this.options.sweepMs ?? 30_000);
    this.sweepTimer.unref();
  }

  /** Processes one team now, coalescing concurrent requests for the same team. */
  process(teamId: string): Promise<void> {
    const running = this.busy.get(teamId);
    if (running) {
      this.again.add(teamId);
      return running;
    }
    const work = (async () => {
      try {
        do {
          this.again.delete(teamId);
          while ((await relayBlockedEvents(this.options.db, teamId)) === BATCH) {
            // a full batch: there may be more
          }
        } while (this.again.has(teamId));
      } catch (err) {
        this.log.error({ err, team: teamId }, "egress.blocked relay failed");
      } finally {
        this.busy.delete(teamId);
      }
    })();
    this.busy.set(teamId, work);
    return work;
  }

  async sweep(): Promise<void> {
    try {
      const all = await this.options.db
        .select({ id: teams.id })
        .from(teams)
        .where(teamStateIn(WORKING_TEAM_STATES));
      for (const { id } of all) await this.process(id);
    } catch (err) {
      countBackgroundFailure("egress-blocked");
      this.log.error({ err }, "egress.blocked sweep failed");
    }
  }

  private listen(): void {
    if (this.closed || this.unlisten) return;
    let listen = this.options.listen;
    if (!listen) {
      if (!this.options.connectionString) throw new Error("egress relay: no LISTEN connection");
      listen = this.owned = createListenClient({
        connectionString: this.options.connectionString,
        applicationName: "kaiju-egress-relay",
      });
    }
    this.unlisten = listen.subscribe(EGRESS_BLOCKED_CHANNEL, {
      notification: (payload) => {
        const team = payload.split(":")[0];
        if (team && UUID.test(team)) void this.process(team.toLowerCase());
      },
      // Anything recorded while nobody listened (first connect and every reconnect).
      listening: () => void this.sweep(),
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.unlisten?.();
    await this.owned?.close();
    await Promise.all([...this.busy.values()]);
  }
}
