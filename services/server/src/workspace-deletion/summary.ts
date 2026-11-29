import {
  inArray,
  scanTeams,
  sql,
  users,
  withTeam,
  WORKING_TEAM_STATES,
  type KaijuDb,
} from "@kaiju/db";

/** A member whose only working Workspace this is: their account stays active (§5.5, Q5). */
export interface LeftWithoutWorkspace {
  readonly id: string;
  readonly name: string;
  readonly email: string;
}

/**
 * What the Delete dialog and the approver see before anything is written (KOBE-791, spec
 * delete-workspace §5.3): how much the Workspace holds and who would be left with no Workspace.
 * Counts every row, Trash included (the deletion removes it all). `files` and `bytes` add up
 * attachments, members' workspace files and project files (their stored versions), so they are
 * a close estimate of what storage holds, not an exact object count.
 */
export interface DeletionSummary {
  readonly members: number;
  readonly leftWithoutWorkspace: readonly LeftWithoutWorkspace[];
  readonly threads: number;
  readonly projects: number;
  readonly files: number;
  readonly bytes: number;
  readonly agents: number;
  readonly skills: number;
  readonly schedules: number;
  readonly connectors: number;
}

interface CountRow extends Record<string, unknown> {
  readonly members: string;
  readonly threads: string;
  readonly projects: string;
  readonly files: string;
  readonly bytes: string;
  readonly agents: string;
  readonly skills: string;
  readonly schedules: string;
  readonly connectors: string;
}

/** The Workspace's own rows, read under its RLS (`withTeam`), plus its member ids. */
async function countsOf(db: KaijuDb, teamId: string) {
  return withTeam(db, teamId, async (tx) => {
    const counts = await tx.execute<CountRow>(sql`
      SELECT
        (SELECT count(*) FROM team_members WHERE team_id = ${teamId}) AS members,
        (SELECT count(*) FROM threads WHERE team_id = ${teamId}) AS threads,
        (SELECT count(*) FROM projects WHERE team_id = ${teamId}) AS projects,
        (SELECT count(*) FROM files WHERE team_id = ${teamId})
          + (SELECT count(*) FROM workspace_files WHERE team_id = ${teamId} AND NOT deleted)
          + (SELECT count(*) FROM project_files WHERE team_id = ${teamId}) AS files,
        (SELECT coalesce(sum(size_bytes), 0) FROM files WHERE team_id = ${teamId})
          + (SELECT coalesce(sum(size), 0) FROM workspace_blobs WHERE team_id = ${teamId})
          + (SELECT coalesce(sum(size_bytes), 0) FROM project_files WHERE team_id = ${teamId})
          AS bytes,
        (SELECT count(*) FROM team_agents WHERE team_id = ${teamId}) AS agents,
        (SELECT count(*) FROM team_skills WHERE team_id = ${teamId}) AS skills,
        (SELECT count(*) FROM schedules WHERE team_id = ${teamId}) AS schedules,
        (SELECT count(*) FROM team_connectors WHERE team_id = ${teamId}) AS connectors`);
    const members = await tx.execute<{ user_id: string }>(
      sql`SELECT user_id FROM team_members WHERE team_id = ${teamId}`,
    );
    return { counts: counts.rows[0], memberIds: members.rows.map((r) => r.user_id) };
  });
}

/**
 * The members of `teamId` who are in no other working Workspace (active, not the Registry): one
 * scan, each team read under its own RLS. A Workspace that is itself pending deletion does not
 * count as somewhere to go.
 */
async function leftWithoutWorkspace(
  db: KaijuDb,
  teamId: string,
  memberIds: readonly string[],
): Promise<LeftWithoutWorkspace[]> {
  if (memberIds.length === 0) return [];
  const elsewhere = new Set(
    (
      await scanTeams(db, "deletionSummary", WORKING_TEAM_STATES, async (tx, team) => {
        if (team.id === teamId || team.registry) return undefined;
        const res = await tx.execute<{ user_id: string }>(
          sql`SELECT user_id FROM team_members
               WHERE team_id = ${team.id} AND user_id IN (${sql.join(
                 memberIds.map((id) => sql`${id}::uuid`),
                 sql`, `,
               )})`,
        );
        return res.rows.map((r) => r.user_id);
      })
    ).flat(),
  );
  const alone = memberIds.filter((id) => !elsewhere.has(id));
  if (alone.length === 0) return [];
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(inArray(users.id, alone));
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email));
}

export async function deletionSummaryOf(db: KaijuDb, teamId: string): Promise<DeletionSummary> {
  const { counts, memberIds } = await countsOf(db, teamId);
  const n = (v: string | undefined) => Number(v ?? 0);
  return {
    members: n(counts?.members),
    leftWithoutWorkspace: await leftWithoutWorkspace(db, teamId, memberIds),
    threads: n(counts?.threads),
    projects: n(counts?.projects),
    files: n(counts?.files),
    bytes: n(counts?.bytes),
    agents: n(counts?.agents),
    skills: n(counts?.skills),
    schedules: n(counts?.schedules),
    connectors: n(counts?.connectors),
  };
}
