import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import {
  eq,
  getMembership,
  getMembershipIn,
  sessionActiveTeams,
  teams,
  withTeam,
  type KaijuTx,
  type TeamRole,
  type TeamState,
} from "@kaiju/db";
import { readRenamedHeader } from "@kaiju/protocol";
import { sessionActiveTeamOf, type AuthVariables } from "../auth/session.js";
import type { ServerDeps } from "../deps.js";
import { delegationOf } from "../kaiju-mcp/delegation.js";
import { grantsOf } from "../skills/registry/grants.js";
import {
  workspaceAllows,
  workspaceNotActiveBody,
  WORKSPACE_PENDING_DELETION,
} from "./workspace-state.js";
import {
  siteRoleAllows,
  skillReviewAllows,
  teamRoleAllows,
  type SitePermission,
  type SiteRole,
  type SkillReviewAction,
  type TeamPermission,
} from "./permissions.js";

/** Header naming the team the client believes is active (multi-tab guard); required on changes. */
export const TEAM_HEADER = "x-kaiju-team";

/**
 * The team header of a request: `x-kaiju-team`, else the pre-rename `x-kobe-team` that API clients
 * and scripts may still send (accepted for one release, KOBE-749; removed in KOBE-754).
 */
export function teamHeaderOf(c: Context): string | undefined {
  return readRenamedHeader((name) => c.req.header(name), TEAM_HEADER);
}

export interface ActiveTeam {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  /** The caller's role in this team, verified for this request. */
  readonly role: TeamRole;
}

/**
 * 409 `workspace_pending_deletion` unless the Workspace's state allows the request (KOBE-789):
 * reads (and the few listed writes) during the grace period, nothing once it is being deleted.
 */
function refusedByState(c: Context, state: TeamState): Response | undefined {
  if (workspaceAllows(state, c.req.method, c.req.path)) return undefined;
  return c.json(workspaceNotActiveBody(state), WORKSPACE_PENDING_DELETION.status);
}

export interface TeamVariables extends AuthVariables {
  team: ActiveTeam;
}

const uuid = z.uuid();
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** 403 unless the caller's site role holds `permission`. Runs after requireSession. */
export function requireSitePermission(permission: SitePermission) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    if (!siteRoleAllows(c.get("siteRole"), permission)) {
      return c.json({ code: "forbidden", message: "You don't have permission to do that." }, 403);
    }
    await next();
  });
}

/** The session's active team pointer (spec D9), or null. */
export async function readActiveTeamId(
  deps: ServerDeps,
  sessionId: string,
): Promise<string | null> {
  const [row] = await deps.database.db
    .select({ teamId: sessionActiveTeams.teamId })
    .from(sessionActiveTeams)
    .where(eq(sessionActiveTeams.sessionId, sessionId));
  return row?.teamId ?? null;
}

/**
 * Whether the request names a team: the team header, a Kaiju MCP admin tool's delegation (its
 * run's team, KOBE-619) or the session's active team (spec D9). For routes where a team is
 * optional (memory items of the portable and Site scopes, KOBE-378); `requireTeam` then resolves it.
 */
export async function requestNamesTeam(
  deps: ServerDeps,
  c: Context<{ Variables: TeamVariables }>,
): Promise<boolean> {
  if (teamHeaderOf(c) !== undefined || delegationOf(c) !== undefined) return true;
  return (await readActiveTeamId(deps, c.get("sessionId"))) !== null;
}

export interface RequireTeamOptions {
  /**
   * KOBE-1154: reads for a later middleware of the same request, run in the membership check's
   * own `withTeam` transaction (one transaction less per request) and only once the caller is
   * found to be a member. Whatever it reads is used only after this middleware let the request
   * through. Not run for a Kaiju MCP admin tool's delegated call.
   */
  readonly alongside?: (c: Context, tx: KaijuTx, teamId: string) => Promise<void>;
}

/**
 * Resolves exactly one team for the request from the session's active team (spec D9) and
 * re-verifies membership under that team's RLS on every request, so removal takes effect at once.
 * Site roles grant nothing here: a site admin who is not a member is refused like anyone.
 * Handlers run their team queries with `withTeam(db, c.var.team.id, ...)`.
 */
export function requireTeam(deps: ServerDeps, options: RequireTeamOptions = {}) {
  return createMiddleware<{ Variables: TeamVariables }>(async (c, next) => {
    // Already resolved for this request by an enclosing router (e.g. /team and /team/invites).
    if (c.var.team !== undefined) return next();
    const claimed = teamHeaderOf(c);
    // A Kaiju MCP admin tool's in-process call (KOBE-619): the run's team, never another; the team
    // header is implied (a different one is refused), membership re-checked as for a session.
    const delegation = delegationOf(c);
    if (delegation !== undefined) {
      if (claimed !== undefined && claimed !== delegation.teamId) {
        return c.json({ code: "team_mismatch", message: "Not the run's team." }, 409);
      }
      const [row] = await deps.database.db
        .select({ id: teams.id, slug: teams.slug, name: teams.name, state: teams.state })
        .from(teams)
        .where(eq(teams.id, delegation.teamId));
      const team = row && { id: row.id, slug: row.slug, name: row.name };
      const role =
        team === undefined
          ? null
          : await getMembership(deps.database.db, team.id, c.get("user").id);
      if (team === undefined || role === null) {
        return c.json(
          { code: "not_a_team_member", message: "You are no longer a member of this team." },
          403,
        );
      }
      const refused = refusedByState(c, row?.state ?? "deleted");
      if (refused) return refused;
      c.set("team", { ...team, role });
      return next();
    }
    // Changes must name the team the client is acting on, so a stale tab can't write to the team
    // another tab switched to. Reads may omit it (the web client always sends it).
    if (claimed === undefined && !SAFE_METHODS.has(c.req.method)) {
      return c.json(
        { code: "team_header_required", message: `Send ${TEAM_HEADER} with team changes.` },
        400,
      );
    }
    if (claimed !== undefined && !uuid.safeParse(claimed).success) {
      return c.json({ code: "invalid_request", message: `${TEAM_HEADER} must be a team id.` }, 400);
    }
    // KOBE-1154: as the session check read it with the account, when it did.
    const known = sessionActiveTeamOf(c.req.raw, c.get("sessionId"));
    const [row] =
      known !== undefined
        ? known === null
          ? []
          : [known]
        : // team-walker-ok: the session's one active team; its state is checked below.
          await deps.database.db
            .select({ id: teams.id, slug: teams.slug, name: teams.name, state: teams.state })
            .from(sessionActiveTeams)
            .innerJoin(teams, eq(teams.id, sessionActiveTeams.teamId))
            .where(eq(sessionActiveTeams.sessionId, c.get("sessionId")));
    const active = row && { id: row.id, slug: row.slug, name: row.name };
    if (!row || !active) {
      return c.json({ code: "no_active_team", message: "Choose a team first." }, 409);
    }
    if (claimed !== undefined && claimed !== active.id) {
      return c.json(
        {
          code: "team_mismatch",
          message: "Your active team changed in another tab. Reload to continue.",
          activeTeamId: active.id,
        },
        409,
      );
    }
    const alongside = options.alongside;
    const role =
      alongside === undefined
        ? await getMembership(deps.database.db, active.id, c.get("user").id)
        : await withTeam(deps.database.db, active.id, async (tx) => {
            const found = await getMembershipIn(tx, active.id, c.get("user").id);
            // Only a member's request reads more of the team (KOBE-1154).
            if (found !== null) await alongside(c, tx, active.id);
            return found;
          });
    if (role === null) {
      return c.json(
        { code: "not_a_team_member", message: "You are no longer a member of this team." },
        403,
      );
    }
    // After membership: someone outside the team learns nothing about its state.
    const refused = refusedByState(c, row.state);
    if (refused) return refused;
    c.set("team", { ...active, role });
    await next();
  });
}

/** 403 unless the caller's role in the active team holds `permission`. Runs after requireTeam. */
export function requireTeamPermission(permission: TeamPermission) {
  return createMiddleware<{ Variables: TeamVariables }>(async (c, next) => {
    if (!teamRoleAllows(c.get("team").role, permission)) {
      return c.json({ code: "forbidden", message: "Your team role doesn't allow that." }, 403);
    }
    await next();
  });
}

/**
 * Requires a Skill Registry action (KOBE-331, SK22): Site admins and the Owner, or a Skill
 * reviewer for the reviewer's actions. The grant is read on every request, so taking it works at
 * once.
 */
export function requireSkillReview(deps: ServerDeps, action: SkillReviewAction) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    if (!(await mayReviewSkills(deps, c.get("siteRole"), c.get("user").id, action))) {
      return c.json(SKILL_REVIEW_FORBIDDEN, 403);
    }
    await next();
  });
}

export const SKILL_REVIEW_FORBIDDEN = {
  code: "forbidden",
  message: "You don't have permission to do that.",
} as const;

/** {@link requireSkillReview}'s check, for a route whose action is in its body (KOBE-334). */
export async function mayReviewSkills(
  deps: ServerDeps,
  siteRole: SiteRole,
  userId: string,
  action: SkillReviewAction,
): Promise<boolean> {
  const grants = siteRoleAllows(siteRole, "site.skills.review")
    ? []
    : await grantsOf(deps.database.db, userId);
  return skillReviewAllows({ siteRole, grants }, action);
}
