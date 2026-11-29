import { Hono } from "hono";
import {
  and,
  eq,
  getMembership,
  inArray,
  teams as teamsTable,
  listTeamChoices,
  teamStateOf,
  readLastTeam,
  rememberLastTeam,
  sessionActiveTeams,
} from "@kaiju/db";
import type { AuthVariables } from "../auth/session.js";
import { readActiveTeamId } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { activeTeamSchema } from "../teams/schemas.js";
import { WORKSPACE_PENDING_DELETION, workspaceNotActiveBody } from "../authz/workspace-state.js";
import { invalidRequest, parseBody } from "../http/request.js";

/**
 * The team switcher's API (spec D9): the caller's teams with their role, and the session's one
 * active team. Site roles add nothing: only memberships are listed or selectable.
 * A new session has no active team: the web picks one from the user's last active team
 * (remembered per user on every switch) and each team's `registry` and `chatReady` (KOBE-456).
 */
export function myTeamsRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;

  app.get("/", async (c) => {
    const userId = c.get("user").id;
    const [choices, activeId, lastId] = await Promise.all([
      listTeamChoices(db, userId),
      readActiveTeamId(deps, c.get("sessionId")),
      readLastTeam(db, userId),
    ]);
    // The end of the grace period, for the banner of a Workspace pending deletion (KOBE-791).
    const pendingIds = choices.filter((m) => m.state === "pending_deletion").map((m) => m.teamId);
    const ends = new Map(
      pendingIds.length === 0
        ? []
        : (
            await db
              .select({ id: teamsTable.id, deleteAfter: teamsTable.deleteAfter })
              .from(teamsTable)
              .where(
                and(inArray(teamsTable.id, pendingIds), eq(teamsTable.state, "pending_deletion")),
              )
          ).map((r) => [r.id, r.deleteAfter?.toISOString() ?? null]),
    );
    const teams = choices.map((m) => ({
      id: m.teamId,
      slug: m.slug,
      name: m.name,
      role: m.role,
      registry: m.registry,
      chatReady: m.chatReady,
      // `pending_deletion`: read-only until it is deleted or the deletion is cancelled (KOBE-789).
      state: m.state,
      deleteAfter: ends.get(m.teamId) ?? null,
    }));
    // A pointer to a team the user has since left is reported as no team.
    const member = (id: string | null) => (teams.some((t) => t.id === id) ? id : null);
    return c.json({ activeTeamId: member(activeId), lastTeamId: member(lastId), teams });
  });

  app.put("/active", async (c) => {
    const body = await parseBody(c, activeTeamSchema);
    if (!body) return invalidRequest(c, "teamId must be a team id.");
    // Same answer for an unknown team and someone else's team: no existence oracle.
    const role = await getMembership(db, body.teamId, c.get("user").id);
    if (role === null) {
      return c.json(
        { code: "not_a_team_member", message: "You are not a member of that team." },
        403,
      );
    }
    // A Workspace pending deletion can still be opened (read-only); one being deleted cannot.
    const state = await teamStateOf(db, body.teamId);
    if (state !== "active" && state !== "pending_deletion") {
      return c.json(workspaceNotActiveBody(state), WORKSPACE_PENDING_DELETION.status);
    }
    const sessionId = c.get("sessionId");
    await db.transaction(async (tx) => {
      await tx
        .insert(sessionActiveTeams)
        .values({ sessionId, teamId: body.teamId })
        .onConflictDoUpdate({
          target: sessionActiveTeams.sessionId,
          set: { teamId: body.teamId, updatedAt: new Date() },
        });
      await rememberLastTeam(tx, c.get("user").id, body.teamId);
    });
    return c.json({ activeTeamId: body.teamId, role });
  });

  return app;
}
