import { countBackgroundFailure } from "@kaiju/telemetry";
import { and, connectors, eq, isNotNull, isNull, sql, type KaijuDb } from "@kaiju/db";
import type { Logger } from "pino";
import type { ConnectorProbe } from "./probe.js";
import { refreshLocked, type RefreshOptions } from "./refresh.js";

/**
 * Re-probe on a protocol mismatch (KOBE-1012, MCP-1b). A call that started from the connector's
 * stored protocol and found it stale (the upstream refused the era, or negotiated another
 * version) still completes by negotiating afresh; the proxy then asks for a re-probe so the
 * stored record catches up. The request only flags the connector, at most once per
 * {@link PROTOCOL_RECHECK_MIN_AGE_MS} since it was last probed or changed, so a flood of reports
 * costs one probe; the refresh job's short tick ({@link recheckProtocols}) runs the periodic
 * refresh for each flagged connector (drift rules, audit) and clears the flag.
 */
export const PROTOCOL_RECHECK_MIN_AGE_MS = 5 * 60_000;
/** How often the refresh job looks for flagged connectors. */
export const PROTOCOL_RECHECK_TICK_MS = 60_000;
/** Flagged connectors re-probed per tick; the rest wait for the next. */
const RECHECK_BATCH = 20;

/**
 * Flags an active, pinned registered connector for a re-probe. False when it is unknown, has
 * no pins, already waits for one, or was probed (or changed) within the window.
 */
export async function requestProtocolRecheck(db: KaijuDb, connectorId: string): Promise<boolean> {
  const age = sql.raw(`interval '${PROTOCOL_RECHECK_MIN_AGE_MS / 1000} seconds'`);
  const flagged = await db
    .update(connectors)
    .set({ protocolRecheckAt: sql`now()` })
    .where(
      and(
        eq(connectors.id, connectorId),
        eq(connectors.status, "active"),
        isNull(connectors.deletedAt),
        isNull(connectors.builtin),
        isNotNull(connectors.toolsHash),
        isNull(connectors.protocolRecheckAt),
        sql`GREATEST(${connectors.refreshedAt}, ${connectors.updatedAt}) < now() - ${age}`,
      ),
    )
    .returning({ id: connectors.id });
  return flagged.length > 0;
}

/**
 * One tick: claims the flagged connectors (clearing the flag, so another replica does not take
 * them too) and refreshes each under its lock; one whose lock is held elsewhere is flagged again
 * for the next tick. A failure on one is logged and never stops the rest. Returns how many it
 * re-probed.
 */
export async function recheckProtocols(
  db: KaijuDb,
  prober: ConnectorProbe,
  log: Pick<Logger, "warn" | "info">,
  options: RefreshOptions = {},
): Promise<number> {
  const claimed = await db.execute<{ id: string }>(sql`
    UPDATE ${connectors} SET protocol_recheck_at = NULL
     WHERE ${connectors.id} IN (
       SELECT ${connectors.id} FROM ${connectors}
        WHERE ${connectors.protocolRecheckAt} IS NOT NULL
        ORDER BY ${connectors.protocolRecheckAt}
        LIMIT ${RECHECK_BATCH}
        FOR UPDATE SKIP LOCKED)
    RETURNING ${connectors.id} AS id`);
  let ran = 0;
  for (const { id } of claimed.rows) {
    try {
      const outcome = await refreshLocked(db, prober, id, options);
      // Another refresh holds its lock (review M3): put the flag back for the next tick.
      if (outcome.status === "skipped" && outcome.reason === "refresh_running") {
        await db
          .update(connectors)
          .set({ protocolRecheckAt: sql`now()` })
          .where(and(eq(connectors.id, id), isNull(connectors.protocolRecheckAt)));
        continue;
      }
      ran += 1;
      log.info(
        { connectorId: id, status: outcome.status },
        "connector re-probed after a protocol mismatch",
      );
    } catch (err) {
      log.warn({ err, connectorId: id }, "connector protocol re-probe failed");
    }
  }
  return ran;
}

export interface ProtocolRecheckJob {
  readonly db: KaijuDb;
  readonly prober: ConnectorProbe;
  readonly logger: Pick<Logger, "warn" | "info">;
  readonly refresh: RefreshOptions;
  /** After a tick that re-probed something: drift emails (KOBE-103). Must not throw. */
  readonly afterTick?: () => Promise<unknown>;
  /** Default {@link PROTOCOL_RECHECK_TICK_MS}; `<= 0` starts nothing. */
  readonly everyMs?: number;
}

/** Starts the tick; returns the stop function, which waits for a tick in flight. */
export function startProtocolRecheck(job: ProtocolRecheckJob): () => Promise<unknown> {
  const everyMs = job.everyMs ?? PROTOCOL_RECHECK_TICK_MS;
  if (everyMs <= 0) return () => Promise.resolve();
  let running = false;
  let current: Promise<unknown> = Promise.resolve();
  const tick = () => {
    if (running) return;
    running = true;
    current = recheckProtocols(job.db, job.prober, job.logger, job.refresh)
      .then(async (ran) => {
        if (ran > 0) await job.afterTick?.();
      })
      .catch((err: unknown) => {
        countBackgroundFailure("connector-protocol-recheck");
        job.logger.warn({ err }, "connector protocol re-probe failed");
      })
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(tick, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    return current;
  };
}
