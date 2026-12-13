import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { getMembership, teamStateOf } from "@kaiju/db";
import type { AuthVariables } from "../auth/session.js";
import { TEAM_HEADER, teamHeaderOf } from "../authz/middleware.js";
import { WORKSPACE_PENDING_DELETION, workspaceNotActiveBody } from "../authz/workspace-state.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, parseBody } from "../http/request.js";
import {
  OPERATION_LIMITS,
  admitOperation,
  rateLimited,
  type OperationLimit,
} from "../operation-limits.js";
import { ruleIdParam, ruleNotFound } from "../policy/http.js";
import { listMyRulesAcrossTeams } from "../policy/my-rules-across.js";
import { ruleIdSchema } from "../policy/schemas.js";
import { deleteUserRule, deleteUserRules } from "../policy/user-rules.js";

/** At most this many rules in one bulk revoke (a Workspace lists at most 1000). */
export const MY_RULES_REVOKE_MAX = 1000;

export const myRulesRevokeBodySchema = z
  .object({ ids: z.array(ruleIdSchema).min(1).max(MY_RULES_REVOKE_MAX) })
  .strict();

type Ctx = Context<{ Variables: AuthVariables }>;

/**
 * My Approvals across Workspaces (`/v1/me/approvals`, KOBE-1005): the member's own remembered
 * approvals from every Workspace they belong to (pending deletion left out, MA-4), with the
 * Workspace's id and name, and revokes that act in the Workspace the `x-kaiju-team` header names,
 * which need not be the session's active one. Membership and the Workspace's state are re-checked
 * on every change; every query runs under that Workspace's RLS. One rate limit for all of it.
 */
export function meApprovalsRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;

  const limited = async (c: Ctx, limit: OperationLimit = OPERATION_LIMITS.myApprovals) => {
    const verdict = await admitOperation(db, limit, c.get("user").id);
    return verdict.allowed ? null : rateLimited(c, limit, verdict);
  };

  /**
   * The Workspace a change acts in, membership re-checked; else the refusal to answer. Unlike
   * `requireTeam()` it ignores Kaiju MCP delegations: no MCP tool calls these routes, and the
   * named Workspace need not be the session's active one.
   */
  const targetTeam = async (c: Ctx): Promise<{ id: string } | Response> => {
    const claimed = teamHeaderOf(c);
    if (claimed === undefined) {
      return c.json(
        { code: "team_header_required", message: `Send ${TEAM_HEADER} with team changes.` },
        400,
      );
    }
    if (!ruleIdSchema.safeParse(claimed).success) {
      return invalidRequest(c, `${TEAM_HEADER} must be a team id.`);
    }
    // Same answer for an unknown team and someone else's: no existence oracle.
    if ((await getMembership(db, claimed, c.get("user").id)) === null) {
      return c.json(
        { code: "not_a_team_member", message: "You are no longer a member of this team." },
        403,
      );
    }
    const state = await teamStateOf(db, claimed);
    if (state !== "active") {
      return c.json(workspaceNotActiveBody(state), WORKSPACE_PENDING_DELETION.status);
    }
    return { id: claimed };
  };

  app.get("/remembered", async (c) => {
    const refused = await limited(c, OPERATION_LIMITS.myApprovalsList);
    if (refused) return refused;
    return c.json({
      rules: await listMyRulesAcrossTeams(db, c.get("user").id, deps.approvals),
    });
  });

  app.post("/remembered/revoke", async (c) => {
    const refused = await limited(c);
    if (refused) return refused;
    const team = await targetTeam(c);
    if (team instanceof Response) return team;
    const body = await parseBody(c, myRulesRevokeBodySchema);
    if (!body)
      return invalidRequest(c, `Send { ids: [...] }, 1 to ${MY_RULES_REVOKE_MAX} rule ids.`);
    const revoked = await deleteUserRules(db, team.id, c.get("user").id, body.ids);
    return c.json({ revoked });
  });

  app.delete("/remembered/:id", async (c) => {
    const refused = await limited(c);
    if (refused) return refused;
    const team = await targetTeam(c);
    if (team instanceof Response) return team;
    const id = ruleIdParam(c);
    if (id === undefined) return invalidRequest(c);
    const removed = await deleteUserRule(db, team.id, c.get("user").id, id);
    return removed ? c.body(null, 204) : ruleNotFound(c);
  });

  return app;
}
