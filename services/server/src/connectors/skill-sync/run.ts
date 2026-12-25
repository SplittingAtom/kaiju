import { countBackgroundFailure } from "@kaiju/telemetry";
import {
  CONNECTOR_SYNC_MAX_ATTEMPTS,
  SYSTEM_ACTOR,
  and,
  asc,
  connectorSkillSyncs,
  eq,
  gt,
  isNull,
  lt,
  ne,
  or,
  pgCodeOf,
  sql,
  teams,
  teamStateIn,
  withTeam,
  WORKING_TEAM_STATES,
  type ConnectorSyncReason,
  type KaijuDatabase,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { Logger } from "pino";
import { recordAudit } from "../../audit/record.js";
import { withLockConnection } from "../../lock-connections.js";
import { refreshOptoutSummary } from "./optout-summary.js";
import { syncConnectorSkillsInTeam, type ConnectorTeamStep, type AddCause } from "./team.js";

/**
 * The connector sync (KOBE-1019, MS-D; spec mcp-skills §5.2), modelled on the Default sync
 * (KOBE-314, `skills/default-sync.ts`): background jobs that carry a connector skill change into
 * every Workspace. A job is queued in the transaction that makes the change (a skill's first
 * approval, a refresh that found a skill gone or back, the connector's removal or new server);
 * jobs run one at a time in `seq` order on the replica holding the lease (a session advisory lock
 * on a dedicated connection). Workspaces are walked in id order, the way the Default sync walks
 * them; each Workspace's step (`team.ts`) and the job's progress commit together, so a crashed job
 * resumes after its last Workspace, and every step is idempotent. A Workspace turning the
 * connector on or off runs its own step inline (`team-store.ts`): no job.
 *
 * A failing job is retried with backoff and parked as `failed` (audited) after
 * {@link CONNECTOR_SYNC_MAX_ATTEMPTS}, so it never blocks the queue.
 */
const SYNC_LEASE = "kaiju.connectors.skill-sync";
const TEAM_BATCH = 50;
const BACKOFF_MS = 30_000;
const BACKOFF_MAX_MS = 30 * 60_000;
/** How often each server looks for due jobs (one indexed query when there are none). */
export const CONNECTOR_SYNC_EVERY_MS = 10_000;

export interface ConnectorSyncDeps {
  readonly database: KaijuDatabase;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
  /** First retry delay; doubles per attempt (tests shorten it). */
  readonly backoffMs?: number;
}

type Job = typeof connectorSkillSyncs.$inferSelect;

/** Another replica took over the job: stop without a trace. */
class LeaseLost extends Error {
  constructor() {
    super("connectors: skill sync lease lost");
  }
}

/** Queues a connector sync in the caller's transaction (it runs after that commits). */
export async function queueConnectorSkillSync(
  tx: KaijuTx,
  connectorId: string,
  reason: ConnectorSyncReason,
): Promise<string> {
  const [row] = await tx
    .insert(connectorSkillSyncs)
    .values({ connectorId, reason })
    .returning({ id: connectorSkillSyncs.id });
  if (!row) throw new Error("connectors: skill sync insert returned no row");
  return row.id;
}

/** What an install made by a job is audited with. */
const CAUSE: Record<ConnectorSyncReason, AddCause> = {
  approved: "approved",
  refreshed: "skill_back",
  connector_removed: "skill_back",
  connector_changed: "skill_back",
};

const COUNTS = ["added", "removed", "optedOut", "nameConflicts"] as const;

/** One Workspace: its step and the job's progress in one transaction (the cursor only moves on). */
async function syncTeam(db: KaijuDb, job: Job, teamId: string): Promise<void> {
  await withTeam(db, teamId, async (tx) => {
    const step: ConnectorTeamStep = await syncConnectorSkillsInTeam(
      tx,
      teamId,
      job.connectorId,
      CAUSE[job.reason],
    );
    // The Site admin's opt-out summary (KOBE-1027): this Workspace's line, refreshed every sync.
    await refreshOptoutSummary(tx, teamId, job.connectorId);
    const moved = await tx
      .update(connectorSkillSyncs)
      .set({
        teamsDone: sql`${connectorSkillSyncs.teamsDone} + 1`,
        afterTeamId: teamId,
        ...Object.fromEntries(COUNTS.map((k) => [k, sql`${connectorSkillSyncs[k]} + ${step[k]}`])),
      })
      .where(
        and(
          eq(connectorSkillSyncs.id, job.id),
          eq(connectorSkillSyncs.status, "running"),
          or(isNull(connectorSkillSyncs.afterTeamId), lt(connectorSkillSyncs.afterTeamId, teamId)),
        ),
      )
      .returning({ id: connectorSkillSyncs.id });
    if (moved.length === 0) throw new LeaseLost();
  });
}

/** Team counts the minimum-count rule (SK26) hides when they are 1 or 2. */
const isMasked = (j: Pick<Job, "optedOut" | "nameConflicts">): boolean =>
  [j.optedOut, j.nameConflicts].some((n) => n > 0 && n < 3);

async function finish(db: KaijuDb, jobId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [done] = await tx
      .update(connectorSkillSyncs)
      .set({ status: "done", finishedAt: new Date(), nextAttemptAt: null })
      .where(and(eq(connectorSkillSyncs.id, jobId), eq(connectorSkillSyncs.status, "running")))
      .returning();
    if (!done) return;
    const masked = isMasked(done);
    await recordAudit(tx, {
      action: "mcp.connector.skills_synced",
      actor: SYSTEM_ACTOR,
      target: {
        connectorId: done.connectorId,
        reason: done.reason,
        teams: done.teamsDone,
        masked,
        ...(masked ? {} : Object.fromEntries(COUNTS.map((k) => [k, done[k]]))),
      },
    });
  });
}

/** Runs one job to its end, or resumes it after its cursor. Throws on failure. */
export async function runConnectorSyncJob(db: KaijuDb, queued: Job): Promise<void> {
  if (queued.status === "queued")
    await db
      .update(connectorSkillSyncs)
      .set({ status: "running", startedAt: new Date() })
      .where(and(eq(connectorSkillSyncs.id, queued.id), eq(connectorSkillSyncs.status, "queued")));
  const [job] = await db
    .select()
    .from(connectorSkillSyncs)
    .where(eq(connectorSkillSyncs.id, queued.id));
  if (!job || job.status !== "running") return;
  let after = job.afterTeamId;
  for (;;) {
    const batch = await db
      .select({ id: teams.id })
      .from(teams)
      .where(and(teamStateIn(WORKING_TEAM_STATES), after ? gt(teams.id, after) : undefined))
      .orderBy(asc(teams.id))
      .limit(TEAM_BATCH);
    for (const team of batch) await syncTeam(db, job, team.id);
    if (batch.length < TEAM_BATCH) break;
    after = batch[batch.length - 1]?.id ?? null;
  }
  await finish(db, job.id);
}

/** Jobs still to run: in `seq` order, skipping any waiting out a backoff. */
const nextJob = (db: KaijuDb) =>
  db
    .select()
    .from(connectorSkillSyncs)
    .where(
      and(
        ne(connectorSkillSyncs.status, "done"),
        ne(connectorSkillSyncs.status, "failed"),
        or(
          isNull(connectorSkillSyncs.nextAttemptAt),
          sql`${connectorSkillSyncs.nextAttemptAt} <= now()`,
        ),
      ),
    )
    .orderBy(asc(connectorSkillSyncs.seq))
    .limit(1);

const errorCode = (err: unknown): string => {
  const pg = pgCodeOf(err);
  return pg ? `pg_${pg.toLowerCase()}` : "error";
};

async function recordFailure(deps: ConnectorSyncDeps, job: Job, err: unknown): Promise<void> {
  const db = deps.database.db;
  const attempts = job.attempts + 1;
  const code = errorCode(err);
  if (attempts < CONNECTOR_SYNC_MAX_ATTEMPTS) {
    const delay = Math.min((deps.backoffMs ?? BACKOFF_MS) * 2 ** (attempts - 1), BACKOFF_MAX_MS);
    await db
      .update(connectorSkillSyncs)
      .set({
        attempts,
        lastError: code,
        nextAttemptAt: sql`now() + make_interval(secs => ${delay / 1000})`,
      })
      .where(eq(connectorSkillSyncs.id, job.id));
    deps.log.warn(
      { err, jobId: job.id, attempts, code },
      "connectors: skill sync failed; retrying",
    );
    return;
  }
  await db.transaction(async (tx: KaijuTx) => {
    const [parked] = await tx
      .update(connectorSkillSyncs)
      .set({
        attempts,
        lastError: code,
        status: "failed",
        startedAt: sql`coalesce(${connectorSkillSyncs.startedAt}, now())`,
        finishedAt: new Date(),
        nextAttemptAt: null,
      })
      .where(eq(connectorSkillSyncs.id, job.id))
      .returning();
    if (!parked) return;
    await recordAudit(tx, {
      action: "mcp.connector.skills_sync_failed",
      actor: SYSTEM_ACTOR,
      target: { connectorId: parked.connectorId, reason: parked.reason, attempts, error: code },
    });
  });
  deps.log.error({ err, jobId: job.id, attempts, code }, "connectors: skill sync parked as failed");
}

async function drain(deps: ConnectorSyncDeps): Promise<number> {
  const db = deps.database.db;
  let ran = 0;
  for (let [job] = await nextJob(db); job; [job] = await nextJob(db)) {
    try {
      await runConnectorSyncJob(db, job);
    } catch (err) {
      if (err instanceof LeaseLost) {
        deps.log.warn({ jobId: job.id }, "connectors: skill sync lease lost; stopping");
        return ran;
      }
      const [fresh] = await db
        .select()
        .from(connectorSkillSyncs)
        .where(eq(connectorSkillSyncs.id, job.id));
      await recordFailure(deps, fresh ?? job, err);
    }
    ran += 1;
  }
  return ran;
}

/**
 * Runs every due connector sync job, on this replica if no other holds the lease. Returns the
 * jobs attempted, or null when another replica holds the lease.
 */
export async function connectorSyncOnce(deps: ConnectorSyncDeps): Promise<number | null> {
  return withLockConnection(deps.database.pool, async (lease) => {
    const client = lease.client;
    let destroy = false;
    try {
      const { rows } = await client.query<{ locked: boolean }>(
        `SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked`,
        [SYNC_LEASE],
      );
      if (!rows[0]?.locked) return null;
      try {
        return await drain(deps);
      } finally {
        await client
          .query(`SELECT pg_advisory_unlock(hashtextextended($1, 0))`, [SYNC_LEASE])
          .catch((err: unknown) => {
            deps.log.warn({ err }, "connectors: skill sync unlock failed; dropping the connection");
            destroy = true;
          });
      }
    } finally {
      lease.release(destroy);
    }
  });
}

/** Runs {@link connectorSyncOnce} whenever a job is due; returns a stop function. */
export function startConnectorSync(
  deps: ConnectorSyncDeps & { readonly everyMs?: number },
): () => Promise<unknown> {
  let running = false;
  let current: Promise<unknown> = Promise.resolve();
  const tick = () => {
    if (running) return;
    running = true;
    current = nextJob(deps.database.db)
      .then(([job]) => (job ? connectorSyncOnce(deps) : null))
      .catch((err: unknown) => {
        countBackgroundFailure("connector-skill-sync");
        deps.log.error({ err }, "connectors: skill sync failed");
      })
      .finally(() => {
        running = false;
      });
  };
  tick();
  const timer = setInterval(tick, deps.everyMs ?? CONNECTOR_SYNC_EVERY_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
    return current;
  };
}
