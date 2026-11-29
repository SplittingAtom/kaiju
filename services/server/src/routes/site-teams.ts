import { Hono } from "hono";
import { asc, eq, teams, teamStateOf, isUniqueViolation } from "@kaiju/db";
import { WORKSPACE_PENDING_DELETION, workspaceNotActiveBody } from "../authz/workspace-state.js";
import type { AuthVariables } from "../auth/session.js";
import { recordAudit } from "../audit/record.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { createTeamWithAdmin, findTeam, findUserId, listMembers } from "../teams/members.js";
import { createTeamSchema, idSchema, renameTeamSchema } from "../teams/schemas.js";
import { siteTeamDeletionRoutes } from "./site-team-deletion.js";
import { siteTeamMembersRoutes } from "./site-team-members.js";
import { progressView } from "../workspace-deletion/progress.js";
import { invalidRequest, param, parseBody } from "../http/request.js";

/**
 * Site admins create teams and name each team's first team admin (spec D8), rename teams and
 * read rosters (team metadata, not content). Since KOBE-638 (Chris, 2026-11-12) they also add
 * existing users, change team roles and remove members (`site-team-members.ts`), audited in the
 * team's own log; they never add themselves (team content stays behind break-glass).
 */
export function siteTeamsRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use(requireSitePermission("site.teams.manage"));

  const teamNotFound = { code: "team_not_found", message: "No team with that id." } as const;
  const userNotFound = { code: "user_not_found", message: "No Kaiju user with that id." } as const;

  app.get("/", async (c) => {
    // team-walker-ok: the Site console's list of every Workspace, with its state.
    const rows = await db
      .select({
        id: teams.id,
        slug: teams.slug,
        name: teams.name,
        createdAt: teams.createdAt,
        // The Site console lists every Workspace with its state (KOBE-789) and, for the state
        // column and the Deleted filter (KOBE-791), the deletion's dates and current step.
        state: teams.state,
        deletionRequestedBy: teams.deletionRequestedBy,
        deleteAfter: teams.deleteAfter,
        deletedAt: teams.deletedAt,
        deletionProgress: teams.deletionProgress,
        deletionStartedAt: teams.deletionStartedAt,
      })
      .from(teams)
      .orderBy(asc(teams.name), asc(teams.slug));
    const iso = (d: Date | null) => d?.toISOString() ?? null;
    return c.json({
      teams: rows.map(({ deletionRequestedBy, deletionProgress, deletionStartedAt, ...t }) => ({
        ...t,
        // The job's current step (KOBE-793 stores a unit key, mapped to its step by progressView).
        deletionStep:
          t.state === "deleting" ? progressView(deletionProgress, deletionStartedAt).step : null,
        createdAt: t.createdAt.toISOString(),
        deletionRequested: deletionRequestedBy !== null,
        deleteAfter: iso(t.deleteAfter),
        deletedAt: iso(t.deletedAt),
      })),
    });
  });

  app.post("/", async (c) => {
    const body = await parseBody(c, createTeamSchema);
    if (!body) return invalidRequest(c, "Give a slug, a name and the first team admin.");
    if (!(await findUserId(db, { id: body.adminUserId }))) return c.json(userNotFound, 404);
    try {
      const team = await createTeamWithAdmin(db, body, body.adminUserId);
      return c.json({ team }, 201);
    } catch (err) {
      if (isUniqueViolation(err)) {
        return c.json({ code: "slug_taken", message: "Another team already uses that slug." }, 409);
      }
      throw err;
    }
  });

  app.patch("/:teamId", async (c) => {
    const teamId = param(c, "teamId", idSchema);
    const body = await parseBody(c, renameTeamSchema);
    if (!teamId.success || !body) return invalidRequest(c);
    // The slug is immutable: it names the team's sandbox namespace.
    const team = await db.transaction(async (tx) => {
      // A deleted Workspace is final (the DW-1 guard refuses with 55000): answer 409, not 500.
      // One pending deletion or being deleted may still be renamed (metadata; KOBE-789 review L4).
      if ((await teamStateOf(tx, teamId.data, { lock: true })) === "deleted") return "deleted";
      const [renamed] = await tx
        .update(teams)
        .set({ name: body.name })
        .where(eq(teams.id, teamId.data))
        .returning({ id: teams.id, slug: teams.slug, name: teams.name });
      if (renamed) {
        await recordAudit(tx, {
          action: "identity.team.renamed",
          teamId: renamed.id,
          target: { name: renamed.name },
        });
      }
      return renamed;
    });
    if (team === "deleted") {
      return c.json(workspaceNotActiveBody("deleted"), WORKSPACE_PENDING_DELETION.status);
    }
    return team ? c.json({ team }) : c.json(teamNotFound, 404);
  });

  app.get("/:teamId/members", async (c) => {
    const teamId = param(c, "teamId", idSchema);
    if (!teamId.success) return invalidRequest(c);
    if (!(await findTeam(db, teamId.data))) return c.json(teamNotFound, 404);
    return c.json({ members: await listMembers(db, teamId.data) });
  });

  // A Workspace's deletion (KOBE-790): its own permissions, the approval rule in the guard.
  app.route("/:teamId/deletion", siteTeamDeletionRoutes(deps));
  app.route("/:teamId", siteTeamMembersRoutes(deps));

  return app;
}
