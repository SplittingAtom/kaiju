import { scanTeams, sql, VISIBLE_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import { withAppendTx } from "../../event-stream/append.js";
import { logger } from "../../logger.js";
import { lockRunRow, lockThreadRow } from "../../runs/store.js";
import { lockElicitation, resolvePending } from "./store.js";

/**
 * KOBE-1025: mcp-proxy polls a pending request about once a second (`proxy_polled_at`). When the
 * replica holding the call dies the row would stay pending until the run ends, so a pass over
 * every team cancels (by Kaiju, no content kept) each pending request not polled for
 * {@link PROXY_STALE_MS}. Safe on every replica: the thread, run and row are locked and the row is
 * checked again, so the second sweeper finds it answered and does nothing.
 */

/** 30 polls missed: also what the proxy itself tolerates before it gives up (30 failed polls). */
export const PROXY_STALE_MS = 30_000;
export const ELICITATION_SWEEP_MS = 15_000;
const BATCH = 100;

interface Stranded {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
}

const staleBefore = (now: Date) => new Date(now.getTime() - PROXY_STALE_MS).toISOString();

/** Cancels every stranded request; returns how many this call cancelled. */
export async function sweepStrandedElicitations(
  db: KaijuDb,
  now: () => Date = () => new Date(),
): Promise<number> {
  const due = await scanTeams(
    db,
    "connector input request sweep",
    VISIBLE_TEAM_STATES,
    async (tx, team) => {
      const res = await tx.execute<{ id: string; thread_id: string; run_id: string }>(sql`
        SELECT id, thread_id, run_id FROM mcp_elicitations
         WHERE team_id = ${team.id} AND status = 'pending'
           AND coalesce(proxy_polled_at, created_at) < ${staleBefore(now())}
         ORDER BY created_at LIMIT ${BATCH}`);
      return res.rows.length === 0
        ? undefined
        : {
            teamId: team.id,
            rows: res.rows.map((r): Stranded => ({
              id: r.id,
              threadId: r.thread_id,
              runId: r.run_id,
            })),
          };
    },
  );
  let cancelled = 0;
  for (const team of due) {
    for (const head of team.rows) {
      try {
        if (await cancelIfStranded(db, team.teamId, head, now())) cancelled += 1;
      } catch (err) {
        logger.error({ err, elicitation_id: head.id }, "connector input request sweep failed");
      }
    }
  }
  return cancelled;
}

async function cancelIfStranded(
  db: KaijuDb,
  teamId: string,
  head: Stranded,
  now: Date,
): Promise<boolean> {
  return withAppendTx(db, teamId, async (tx) => {
    const thread = await lockThreadRow(tx, teamId, head.threadId);
    const run = await lockRunRow(tx, teamId, head.runId);
    const row = await lockElicitation(tx, teamId, head.id);
    if (!thread || !run || row?.status !== "pending") return false;
    // Polled (or answered) since the scan: the proxy is alive.
    const fresh = await tx.execute<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM mcp_elicitations
       WHERE team_id = ${teamId} AND id = ${row.id}
         AND coalesce(proxy_polled_at, created_at) >= ${staleBefore(now)}`);
    if ((fresh.rows[0]?.n ?? 0) > 0) return false;
    await resolvePending(tx, thread, run, row, { action: "cancel", by: "kaiju" });
    return true;
  });
}
