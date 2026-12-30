import { ASK_STRANDED_AFTER_MS } from "@kaiju/protocol";
import { scanTeams, sql, WORKING_TEAM_STATES, type KaijuDb } from "@kaiju/db";
import { withAppendTx } from "../event-stream/append.js";
import { logger } from "../logger.js";
import { lockRunRow, lockThreadRow } from "../runs/store.js";
import { resolveQuestionInTx } from "./service.js";
import { lockQuestion } from "./store.js";

/**
 * KOBE-1169 (§5 step 6, as KOBE-1025): the tool polls a pending question about every 25 s
 * (`last_polled_at`). When its sandbox or the replica holding the poll went away for good the row
 * would wait until the run ends, so a pass over every team times out each pending question no
 * poll touched for {@link ASK_STRANDED_AFTER_MS} (or past its time by as long). Safe on every
 * replica: the thread, run and row are locked and checked again, so a second sweeper does nothing.
 */
export const AGENT_QUESTION_SWEEP_MS = 30_000;
const BATCH = 100;

interface Stranded {
  readonly id: string;
  readonly threadId: string;
  readonly runId: string;
}

const staleBefore = (now: Date) => new Date(now.getTime() - ASK_STRANDED_AFTER_MS).toISOString();

const STRANDED = (before: string) => sql`status = 'pending'
  AND (coalesce(last_polled_at, created_at) < ${before} OR expires_at < ${before})`;

/** Times out every stranded question; returns how many this call resolved. */
export async function sweepStrandedQuestions(
  db: KaijuDb,
  now: () => Date = () => new Date(),
): Promise<number> {
  const due = await scanTeams(db, "agent question sweep", WORKING_TEAM_STATES, async (tx, team) => {
    const res = await tx.execute<{ id: string; thread_id: string; run_id: string }>(sql`
      SELECT id, thread_id, run_id FROM agent_questions
       WHERE team_id = ${team.id} AND ${STRANDED(staleBefore(now()))}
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
  });
  let resolved = 0;
  for (const team of due) {
    for (const head of team.rows) {
      try {
        if (await timeOutIfStranded(db, team.teamId, head, now())) resolved += 1;
      } catch (err) {
        logger.error({ err, question_id: head.id }, "agent question sweep failed");
      }
    }
  }
  return resolved;
}

async function timeOutIfStranded(
  db: KaijuDb,
  teamId: string,
  head: Stranded,
  now: Date,
): Promise<boolean> {
  return withAppendTx(db, teamId, async (tx) => {
    const thread = await lockThreadRow(tx, teamId, head.threadId);
    const run = await lockRunRow(tx, teamId, head.runId);
    const row = await lockQuestion(tx, teamId, head.id);
    if (!thread || !run || row?.status !== "pending") return false;
    // Polled (or answered) since the scan: the tool is alive.
    const still = await tx.execute(sql`
      SELECT 1 FROM agent_questions
       WHERE team_id = ${teamId} AND id = ${row.id} AND ${STRANDED(staleBefore(now))}`);
    if (still.rows.length === 0) return false;
    await resolveQuestionInTx(tx, thread, run, row, { status: "timed_out" });
    return true;
  });
}
