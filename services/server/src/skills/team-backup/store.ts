import {
  and,
  eq,
  sql,
  SYSTEM_ACTOR,
  teams,
  teamSkillBackups,
  teamStateIn,
  WORKING_TEAM_STATES,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { TeamSkillBackup, TeamSkillBackupFailure } from "@kaiju/protocol";
import { recordAudit } from "../../audit/record.js";
import {
  mirrorBackoffMs,
  MIRROR_ERROR_MAX,
  MIRROR_FAILURES_SHOWN,
} from "../mirror/mirror-store.js";

/**
 * What a Workspace's skill backup has pushed and still has to (KOBE-1194). Every statement runs in the
 * Workspace's own `withTeam()` transaction. A result is stored only while the backup still points at
 * the repository it was pushed to, so a change or a disconnect in the middle of a push wins.
 */
export type TeamBackupRow = typeof teamSkillBackups.$inferSelect;

/** The backup, while the Workspace is in use: one waiting to be deleted sends nothing more. */
export async function activeTeamBackup(tx: KaijuTx, teamId: string): Promise<TeamBackupRow | null> {
  const [team] = await tx
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.id, teamId), teamStateIn(WORKING_TEAM_STATES)));
  return team ? readTeamBackup(tx, teamId) : null;
}

export async function readTeamBackup(tx: KaijuTx, teamId: string): Promise<TeamBackupRow | null> {
  const [row] = await tx.select().from(teamSkillBackups).where(eq(teamSkillBackups.teamId, teamId));
  return row ?? null;
}

export interface PendingTeamVersion {
  readonly skillId: string;
  readonly version: number;
  readonly name: string;
  readonly semver: string;
  readonly contentHash: string;
  readonly storageKey: string;
  readonly sizeBytes: number;
  readonly packageHash: string | null;
  readonly packageStorageKey: string | null;
  /** Other skills that had this name and version before (renamed or deleted ones). */
  readonly namesakes: number;
  /** A newer version of the skill is in the repository already. */
  readonly behind: boolean;
  readonly attempts: number;
}

/**
 * Published: approved in the Workspace's skill review and not suspended, of a team skill that is not
 * deleted, and not on the Site's blocklist. Personal skills have no row in `team_skill_versions`.
 */
const PUBLISHED = sql`
  FROM team_skill_versions v
  JOIN team_skills s ON s.team_id = v.team_id AND s.id = v.skill_id AND s.deleted_at IS NULL
  JOIN team_skill_reviews r ON r.team_id = v.team_id AND r.skill_id = v.skill_id
   AND r.version = v.version AND r.scope = 'team' AND r.status = 'approved' AND r.suspended_at IS NULL
  LEFT JOIN team_skill_backup_versions b
    ON b.team_id = v.team_id AND b.skill_id = v.skill_id AND b.version = v.version
 WHERE NOT EXISTS (SELECT 1 FROM skill_blocklist x WHERE x.content_hash IN (v.content_hash, v.package_hash))`;

/** The versions to push now, oldest first. */
export async function pendingTeamVersions(
  tx: KaijuTx,
  teamId: string,
  now: Date,
  limit: number,
): Promise<PendingTeamVersion[]> {
  const res = await tx.execute<Record<string, unknown>>(sql`
    SELECT v.skill_id, v.version, v.semver, coalesce(v.frontmatter->>'name', s.slug) AS name, v.content_hash,
           v.storage_key, v.size_bytes, v.package_hash, v.package_storage_key,
           (SELECT count(DISTINCT o.skill_id)::int FROM team_skill_versions o
             WHERE o.team_id = v.team_id AND o.skill_id <> v.skill_id AND o.semver = v.semver
               AND o.frontmatter->>'name' = v.frontmatter->>'name'
               AND (o.uploaded_at, o.skill_id) < (v.uploaded_at, v.skill_id)) AS namesakes,
           EXISTS (SELECT 1 FROM team_skill_backup_versions n
             WHERE n.team_id = v.team_id AND n.skill_id = v.skill_id AND n.version > v.version
               AND n.status = 'pushed') AS behind,
           coalesce(b.attempts, 0) AS attempts
    ${PUBLISHED}
      AND v.team_id = ${teamId}
      AND (b.status IS NULL OR (b.status = 'failed'
           AND (b.next_attempt_at IS NULL OR b.next_attempt_at <= ${now.toISOString()}::timestamptz)))
     ORDER BY v.uploaded_at, v.skill_id, v.version
     LIMIT ${limit}`);
  return res.rows.map((r) => ({
    skillId: String(r.skill_id),
    version: Number(r.version),
    name: String(r.name),
    semver: String(r.semver),
    contentHash: String(r.content_hash),
    storageKey: String(r.storage_key),
    sizeBytes: Number(r.size_bytes),
    packageHash: r.package_hash === null ? null : String(r.package_hash),
    packageStorageKey: r.package_storage_key === null ? null : String(r.package_storage_key),
    namesakes: Number(r.namesakes),
    behind: r.behind === true,
    attempts: Number(r.attempts),
  }));
}

type Key = Pick<PendingTeamVersion, "skillId" | "version">;
/** Where a push went: a result counts only while the backup still points there. */
export type PushedTo = Pick<TeamBackupRow, "teamId" | "connectionId" | "hostRepoId" | "branch">;

const still = (to: PushedTo) => sql`
  FROM team_skill_backups k WHERE k.team_id = ${to.teamId} AND k.connection_id = ${to.connectionId}
   AND k.host_repo_id = ${to.hostRepoId} AND k.branch = ${to.branch}`;

/** Whether the backup still points there (asked before each push). */
export async function stillBacksUpTo(db: KaijuDb, to: PushedTo): Promise<boolean> {
  return withTeam(db, to.teamId, async (tx) => {
    const { rows } = await tx.execute(sql`SELECT 1 ${still(to)}`);
    return rows.length > 0;
  });
}

export async function recordPushed(
  db: KaijuDb,
  to: PushedTo,
  v: Key,
  pushed: { readonly commit: string; readonly tag: string },
  now: Date,
): Promise<void> {
  await withTeam(db, to.teamId, async (tx) => {
    const { rows } = await tx.execute(sql`
      INSERT INTO team_skill_backup_versions AS b
        (team_id, skill_id, version, status, "commit", tag, pushed_at)
      SELECT k.team_id, ${v.skillId}::uuid, ${v.version}::int, 'pushed', ${pushed.commit}::text,
             ${pushed.tag}::text, ${now.toISOString()}::timestamptz
      ${still(to)}
      ON CONFLICT (team_id, skill_id, version) DO UPDATE SET status = 'pushed',
        "commit" = excluded."commit", tag = excluded.tag, pushed_at = excluded.pushed_at,
        attempts = 0, last_error = NULL, next_attempt_at = NULL
      RETURNING 1`);
    if (rows.length === 0) return;
    await recordAudit(tx, {
      actor: SYSTEM_ACTOR,
      teamId: to.teamId,
      action: "skill.backup.pushed",
      target: { skillId: v.skillId, version: v.version, commitSha: pushed.commit },
    });
  });
}

/** One version could not be pushed; the next one still may. */
export async function recordVersionFailed(
  db: KaijuDb,
  to: PushedTo,
  v: Key & { readonly attempts: number },
  error: string,
  now: Date,
): Promise<void> {
  const attempts = v.attempts + 1;
  await withTeam(db, to.teamId, async (tx) => {
    const { rows } = await tx.execute(sql`
      INSERT INTO team_skill_backup_versions
        (team_id, skill_id, version, status, attempts, last_error, next_attempt_at)
      SELECT k.team_id, ${v.skillId}::uuid, ${v.version}::int, 'failed', ${attempts}::int,
             ${error.slice(0, MIRROR_ERROR_MAX)}::text, ${retryAt(now, attempts)}::timestamptz
      ${still(to)}
      ON CONFLICT (team_id, skill_id, version) DO UPDATE SET status = 'failed',
        attempts = excluded.attempts, last_error = excluded.last_error,
        next_attempt_at = excluded.next_attempt_at
      RETURNING 1`);
    if (rows.length === 0 || attempts > 1) return;
    await recordAudit(tx, {
      actor: SYSTEM_ACTOR,
      teamId: to.teamId,
      action: "skill.backup.failed",
      target: { skillId: v.skillId, version: v.version },
    });
  });
}

const retryAt = (now: Date, attempts: number) =>
  new Date(now.getTime() + mirrorBackoffMs(attempts)).toISOString();

/** Nothing could be pushed at all: shown on the backup, and tried again later. */
export async function recordBackupFailed(
  db: KaijuDb,
  row: TeamBackupRow,
  error: string,
  now: Date,
): Promise<void> {
  const failures = row.failures + 1;
  await withTeam(db, row.teamId, async (tx) => {
    const { rows } = await tx.execute(sql`
      UPDATE team_skill_backups SET last_error = ${error.slice(0, MIRROR_ERROR_MAX)},
             failures = ${failures}, next_attempt_at = ${retryAt(now, failures)}::timestamptz
       WHERE team_id IN (SELECT k.team_id ${still(row)}) RETURNING 1`);
    if (rows.length === 0 || failures > 1) return;
    await recordAudit(tx, {
      actor: SYSTEM_ACTOR,
      teamId: row.teamId,
      action: "skill.backup.failed",
      target: {},
    });
  });
}

/** The repository was reached: its name as the host has it now, and no error any more. */
export async function recordReached(
  db: KaijuDb,
  row: TeamBackupRow,
  repository: string,
): Promise<void> {
  if (row.lastError === null && row.repository === repository) return;
  await withTeam(db, row.teamId, (tx) =>
    tx.execute(sql`
      UPDATE team_skill_backups SET last_error = NULL, failures = 0, next_attempt_at = NULL,
             repository = ${repository}
       WHERE team_id IN (SELECT k.team_id ${still(row)})`),
  );
}

/** Makes everything that failed due now; false without a backup. */
export async function retryTeamBackup(tx: KaijuTx, teamId: string): Promise<boolean> {
  const { rows } = await tx.execute(sql`
    UPDATE team_skill_backups SET next_attempt_at = NULL WHERE team_id = ${teamId} RETURNING 1`);
  await tx.execute(sql`
    UPDATE team_skill_backup_versions SET next_attempt_at = NULL
     WHERE team_id = ${teamId} AND status = 'failed'`);
  return rows.length > 0;
}

/** The backup as its Workspace admins see it. */
export async function teamBackupView(tx: KaijuTx, teamId: string): Promise<TeamSkillBackup | null> {
  const row = await readTeamBackup(tx, teamId);
  if (!row) return null;
  const counts = await tx.execute<Record<string, unknown>>(sql`
    SELECT (SELECT count(*)::int FROM team_skill_backup_versions WHERE team_id = ${teamId} AND status = 'pushed') AS pushed,
           (SELECT max(pushed_at) FROM team_skill_backup_versions WHERE team_id = ${teamId}) AS last,
           count(*) FILTER (WHERE b.status IS NULL)::int AS pending,
           count(*) FILTER (WHERE b.status = 'failed')::int AS failed,
           (SELECT display_name FROM git_connections
             WHERE team_id = ${teamId} AND id = ${row.connectionId}) AS connection
    ${PUBLISHED} AND v.team_id = ${teamId}`);
  const failures = await tx.execute<Record<string, unknown>>(sql`
    SELECT v.skill_id, v.version, v.semver, coalesce(v.frontmatter->>'name', s.slug) AS name, b.attempts, b.last_error,
           b.next_attempt_at
    ${PUBLISHED} AND v.team_id = ${teamId} AND b.status = 'failed'
     ORDER BY b.next_attempt_at NULLS FIRST, v.uploaded_at LIMIT ${MIRROR_FAILURES_SHOWN}`);
  const c = counts.rows[0] ?? {};
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    connectionId: row.connectionId,
    connectionName: String(c.connection),
    repository: row.repository,
    branch: row.branch,
    pushed: Number(c.pushed),
    pending: Number(c.pending),
    failed: Number(c.failed),
    lastPushedAt: iso(c.last),
    error: row.lastError,
    nextAttemptAt: iso(row.nextAttemptAt),
    failures: failures.rows.map((r): TeamSkillBackupFailure => ({
      skillId: String(r.skill_id),
      version: Number(r.version),
      name: String(r.name),
      semver: String(r.semver),
      attempts: Number(r.attempts),
      lastError: String(r.last_error),
      nextAttemptAt: iso(r.next_attempt_at),
    })),
  };
}
