import { and, eq, projectMembers, projects, sql, teamMembers, type KaijuTx } from "@kaiju/db";
import {
  effectiveProjectRole,
  projectPermissions,
  type ProjectAction,
  type ProjectRole,
  type ProjectSaveMode,
} from "@kaiju/protocol";
import type { TeamRole } from "@kaiju/db";
import { saveModeOf } from "./save-mode.js";

export type ProjectRow = typeof projects.$inferSelect;

/**
 * A caller's standing in one project or shared folder: the one place `projectPermissions` is fed.
 * Every read and write path starts from {@link loadAccess} (`access-callers.test.ts`).
 */
export interface ProjectAccess {
  readonly project: ProjectRow;
  /**
   * Effective role: explicit row, else `editor` for a contributor in a folder open to
   * contributors (KOBE-1201, SF3), else an implicit `reader` (every workspace member, RV1); a team
   * admin without a row acts as owner and has none (`my_role` null, PR3).
   */
  readonly role: ProjectRole | undefined;
  /** How changes are saved (KOBE-1201): {@link saveModeOf}. */
  readonly saveMode: ProjectSaveMode;
  readonly can: Record<ProjectAction, boolean>;
}

/**
 * The one place a role becomes rights: effective role and `projectPermissions` (PR3, RV1, SF2,
 * SF3, SF9). `project` is left out only for rights that need no project (create).
 */
export function decide(
  teamRole: TeamRole,
  explicit: ProjectRole | undefined,
  project?: Pick<ProjectRow, "kind" | "editAccess">,
): { role: ProjectRole | undefined; can: Record<ProjectAction, boolean> } {
  const target = project && { kind: project.kind, edit_access: project.editAccess };
  const role =
    explicit === undefined && teamRole === "team_admin"
      ? undefined
      : effectiveProjectRole(teamRole, explicit, target);
  return { role, can: projectPermissions(teamRole, explicit, target) };
}

async function teamRoleOf(tx: KaijuTx, teamId: string, userId: string): Promise<TeamRole | null> {
  const [row] = await tx
    .select({ role: teamMembers.role })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, teamId), eq(teamMembers.userId, userId)));
  return row?.role ?? null;
}

/**
 * The caller's access to `projectId`, or undefined when the project does not exist in the team or
 * the caller is not a member of the team (callers answer 404 for both). Every workspace member
 * views every project of the workspace (RV1).
 */
export async function loadAccess(
  tx: KaijuTx,
  viewer: { teamId: string; userId: string },
  projectId: string,
  options: { lock?: boolean } = {},
): Promise<ProjectAccess | undefined> {
  const query = tx
    .select()
    .from(projects)
    .where(and(eq(projects.teamId, viewer.teamId), eq(projects.id, projectId)));
  const [project] = await (options.lock ? query.for("update") : query);
  if (!project) return undefined;
  const teamRole = await teamRoleOf(tx, viewer.teamId, viewer.userId);
  if (teamRole === null) return undefined;
  const [member] = await tx
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(
        eq(projectMembers.teamId, viewer.teamId),
        eq(projectMembers.projectId, projectId),
        eq(projectMembers.userId, viewer.userId),
      ),
    );
  const { role, can } = decide(teamRole, member?.role, project);
  return can.view ? { project, role, can, saveMode: saveModeOf(project) } : undefined;
}

/** Team role of `userId` (for create checks outside a project). */
export const teamRoleFor = teamRoleOf;

/**
 * SQL condition: `userId` may view project `p` (RV1): every member of the project's workspace
 * does. Mirrors `projectPermissions(...).view` for set queries (lists, mounts, shared-thread reads).
 */
export function viewableBy(userId: string | ReturnType<typeof sql>, alias = "p") {
  const p = sql.raw(alias);
  return sql`EXISTS (SELECT 1 FROM team_members tm
                      WHERE tm.team_id = ${p}.team_id AND tm.user_id = ${userId})`;
}

/**
 * Active-team projects `userId` may view (all of them for a team member, RV1): threads shared to
 * them are readable (PR3 "read conversations shared to the project"). Nothing for someone who is
 * not in the team.
 */
export async function memberProjectIds(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<readonly string[]> {
  const res = await tx.execute<{ id: string }>(sql`
    SELECT p.id FROM projects p
     WHERE p.team_id = ${teamId} AND ${viewableBy(userId)}`);
  return res.rows.map((r) => r.id);
}
