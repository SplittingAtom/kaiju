import type { RunStartedBy } from "@kaiju/protocol";
import { sql, type KaijuTx } from "@kaiju/db";
import { RESUME_KEY_PREFIX } from "../mcp/tasks/resume.js";

/** More links than any real chain of tasks and retries; a longer one counts as a schedule. */
const MAX_LINKS = 100;

const TASK_KEY = `^${RESUME_KEY_PREFIX}[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`;

/**
 * Who is behind each run (KOBE-1212): a run's own `trigger` says `user` also where the server posted
 * the message. Saving shared files without asking needs a member who sent one (AP3).
 *
 * - `member`: the member's own message in an ordinary conversation, or their Retry of one;
 * - `schedule`: a scheduled run, or a run that goes back to one: resumed by a connector's task
 *   (KOBE-987) that a scheduled run started, also through several tasks, or the retry of such a run;
 * - `server`: anything else the server started: resumed by a task of a member's run, and every run in
 *   a test, eval or scenario conversation, where the prompt may be an agent's.
 *
 * Fails closed: a link that can't be followed (the task is gone) counts as `schedule`, and a run that
 * isn't found has no entry. A task's run is known by its client key, written with the run itself. A
 * member who sends such a key only loses the saves without asking.
 */
export async function runsStartedBy(
  tx: KaijuTx,
  teamId: string,
  runIds: readonly string[],
): Promise<ReadonlyMap<string, RunStartedBy>> {
  if (runIds.length === 0) return new Map();
  const res = await tx.execute<{ run_id: string; started_by: RunStartedBy }>(sql`
    WITH RECURSIVE link AS (
      SELECT r.id AS run_id, r.trigger, r.retry_of_run_id, r.client_key, 0 AS depth,
             (t.is_test OR t.skill_test OR t.skill_eval OR t.agent_scenario_run_id IS NOT NULL)
               AS testing
        FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
       WHERE r.team_id = ${teamId} AND r.id IN ${[...runIds]}
      UNION ALL
      SELECT l.run_id, p.trigger, p.retry_of_run_id, p.client_key, l.depth + 1, l.testing
        FROM link l
        JOIN runs p ON p.team_id = ${teamId}
         AND p.id = coalesce(l.retry_of_run_id,
                             (SELECT c.run_id FROM connector_tasks c
                               WHERE c.team_id = ${teamId}
                                 AND c.id = CASE WHEN l.client_key ~ ${TASK_KEY}
                                   THEN right(l.client_key, 36)::uuid END))
       WHERE l.trigger <> 'schedule' AND l.depth < ${MAX_LINKS}
    ), origin AS (
      SELECT DISTINCT ON (run_id) * FROM link ORDER BY run_id, depth DESC
    )
    SELECT o.run_id,
           CASE WHEN o.trigger = 'schedule' OR o.retry_of_run_id IS NOT NULL
                  OR starts_with(coalesce(o.client_key, ''), ${RESUME_KEY_PREFIX}) THEN 'schedule'
                WHEN o.testing OR EXISTS (
                  SELECT 1 FROM link l
                   WHERE l.run_id = o.run_id
                     AND starts_with(coalesce(l.client_key, ''), ${RESUME_KEY_PREFIX})) THEN 'server'
                ELSE 'member' END AS started_by
      FROM origin o`);
  return new Map(res.rows.map((r) => [r.run_id, r.started_by]));
}
