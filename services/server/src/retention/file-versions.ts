import {
  JOB_STATEMENT_TIMEOUT,
  SYSTEM_ACTOR,
  lockLegalHolds,
  sql,
  withTeam,
  type FileVersionRetention,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { PROJECT_BLOB_GRACE } from "../projects/tree.js";
import { auditTimeout } from "./locks.js";

/**
 * Retention of workspace file versions (KOBE-876, HTML iteration spec HI5). Per file (team,
 * member, path) a version is kept while it is among the newest `keepVersions` or younger than
 * `keepDays` days, whichever keeps more (Site settings, `readFileVersionRetention`); older ones
 * are deleted by the nightly retention pass in bounded batches, each in one team transaction that
 * takes the legal-hold lock first (a hold approved meanwhile waits; one placed earlier wins), and
 * never a version of a member a hold covers (the table's delete guard backs this up). Audited
 * with the count only (`retention.file_versions_purged`), last.
 *
 * The content stays a workspace blob: once no version and no live file names it, workspace
 * collection deletes it. The batch restarts that blob's collection grace (`released_at`), as an
 * overwrite of the file would, so a reader that resolved the version just before still finds it.
 * A version that named a project object (a file mounted from a project points at the project's
 * tree) re-queues that object for the retention blob deleter (`requeueVersionObjects`): the
 * deleter dropped its queue entry while the version still named it, and frees it now if nothing
 * else does. Offboarding deletes versions the same way; Workspace deletion's object-storage step
 * sweeps the whole team prefix.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A data-modifying CTE body for a statement whose CTE `gone` returns deleted versions'
 * `user_id, blob_key`: queues each key in a project tree of the team
 * (`<prefix>teams/<team>/projects/<project>/...`, the table's CHECK pins the team segment) for
 * the retention blob deleter, after the project grace, with the project as its `thread_id` (as
 * `queueProjectBlobs` does). The deleter re-checks references and holds. Workspace content keys
 * need nothing: workspace collection frees them once no file or version names them.
 */
export function requeueVersionObjects(teamId: string): ReturnType<typeof sql> {
  if (!UUID.test(teamId)) throw new Error("file versions: team must be a lowercase UUID");
  const project = `teams/${teamId}/projects/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/`;
  return sql`
    INSERT INTO retention_blob_deletions (team_id, key, thread_id, owner_user_id, enqueued_at)
    SELECT DISTINCT ON (q.key) ${teamId}::uuid, q.key, q.project_id::uuid, q.user_id,
           now() + ${PROJECT_BLOB_GRACE}
      FROM (SELECT g.blob_key AS key, g.user_id, substring(g.blob_key from ${project}) AS project_id
              FROM gone g) q
     WHERE q.project_id IS NOT NULL
    ON CONFLICT (team_id, key) DO NOTHING`;
}

/** Rows one statement deletes at most. */
export const FILE_VERSION_SWEEP_BATCH = 1000;
/** Batches per team and pass (at most 50 000 rows); the next pass goes on. */
export const FILE_VERSION_SWEEP_MAX_BATCHES = 50;

export interface FileVersionPurgeCounts {
  readonly rows: number;
}

export const NO_FILE_VERSION_PURGE: FileVersionPurgeCounts = { rows: 0 };

export interface FileVersionSweepOptions {
  readonly stop?: () => boolean;
  readonly batch?: number;
  readonly maxBatches?: number;
}

async function sweepBatch(
  tx: KaijuTx,
  teamId: string,
  settings: FileVersionRetention,
  limit: number,
): Promise<number> {
  // Before the hold lock: a pending hold approval must not make the sweep wait without bound.
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '5s'`));
  await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${JOB_STATEMENT_TIMEOUT}'`));
  await lockLegalHolds(tx);
  const res = await tx.execute<{ rows: string }>(sql`
    WITH ranked AS (
      SELECT v.id, v.user_id, v.created_at,
             row_number() OVER (PARTITION BY v.user_id, v.path ORDER BY v.version DESC) AS rank
        FROM workspace_file_versions v
       WHERE v.team_id = ${teamId}
    ), doomed AS (
      SELECT r.id FROM ranked r
       WHERE r.rank > ${settings.keepVersions}
         AND r.created_at < now() - make_interval(days => ${settings.keepDays})
         AND NOT public.legal_hold_covers(${teamId}::uuid, r.user_id)
       ORDER BY r.created_at
       LIMIT ${limit}
    ), gone AS (
      DELETE FROM workspace_file_versions v USING doomed d
       WHERE v.team_id = ${teamId} AND v.id = d.id
      RETURNING v.user_id, v.sha256, v.blob_key
    ), requeued AS (${requeueVersionObjects(teamId)}
    ), released AS (
      UPDATE workspace_blobs b SET released_at = now()
        FROM (SELECT DISTINCT user_id, sha256 FROM gone) g
       WHERE b.team_id = ${teamId} AND b.user_id = g.user_id AND b.sha256 = g.sha256
      RETURNING 1
    )
    SELECT (SELECT count(*) FROM gone) AS rows, (SELECT count(*) FROM released) AS blobs`);
  const rows = Number(res.rows[0]?.rows ?? 0);
  if (rows > 0) {
    await auditTimeout(tx);
    await recordAudit(tx, {
      action: "retention.file_versions_purged",
      actor: SYSTEM_ACTOR,
      teamId,
      target: { rows },
    });
  }
  return rows;
}

/** Deletes one team's versions past retention: batches until a short one, the cap or `stop`. */
export async function purgeExpiredFileVersions(
  db: KaijuDb,
  teamId: string,
  settings: FileVersionRetention,
  options: FileVersionSweepOptions = {},
): Promise<FileVersionPurgeCounts> {
  const limit = options.batch ?? FILE_VERSION_SWEEP_BATCH;
  let rows = 0;
  for (let i = 0; i < (options.maxBatches ?? FILE_VERSION_SWEEP_MAX_BATCHES); i++) {
    if (options.stop?.()) break;
    const n = await withTeam(db, teamId, (tx) => sweepBatch(tx, teamId, settings, limit));
    rows += n;
    if (n < limit) break;
  }
  return { rows };
}
