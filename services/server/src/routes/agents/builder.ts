import { getMembership, sql } from "@kaiju/db";
import { Hono, type Context } from "hono";
import { agentAccess, canCreateAgent } from "../../agents/access.js";
import { agentResponse, notFound } from "../../agents/http.js";
import { makeTeamOwned, type OwnerSwitchError } from "../../agents/drafts/owner-switch.js";
import { teamRoleAllows } from "../../authz/permissions.js";
import { type TeamVariables } from "../../authz/middleware.js";
import { delegationOf } from "../../kaiju-mcp/delegation.js";
import { mountAgentDraftRoutes } from "./drafts.js";
import { actorOf, locationFor, mayDangerous, type AgentKit, type Ctx } from "./shared.js";

/**
 * The Agent builder's routes for team and personal agents (KOBE-1030, AGB-1): draft revisions,
 * Undo, held changes and the live stream (`drafts.ts`), and Make team-owned (5.12, AB-10):
 * `POST /:id/make-team-owned` moves the caller's never-published personal draft into the active
 * Workspace (Contributors and Team admins), keeping its id. A member decision: never from a Kaiju
 * MCP (agent) caller.
 */

const OWNER_SWITCH_ERRORS: Readonly<Record<OwnerSwitchError, readonly [number, string]>> = {
  not_found: [404, "No such agent."],
  published: [
    409,
    "This agent is already published: only a never-published draft can become team-owned.",
  ],
  archived: [409, "This agent is archived."],
  bound_elsewhere: [409, "This agent belongs to another Workspace's content and stays there."],
  transfer_pending: [409, "This agent has a pending transfer. Cancel it first."],
  rostered: [409, "This agent is on a roster. Remove it first."],
  agent_turn: [409, "The agent is changing this draft. Try again when its turn ends."],
  limit_reached: [409, "This Workspace has reached its agent limit."],
};

export function agentBuilderRoutes(kit: AgentKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { db, visible, deps } = kit;

  mountAgentDraftRoutes(app, {
    db,
    deps,
    async resolve(raw: Context) {
      const c = raw as Ctx;
      const agent = await visible(c);
      if (!agent) return null;
      return {
        agent,
        location: locationFor(c, agent.scope),
        access: agentAccess(actorOf(c), agent),
      };
    },
    userId: (c) => (c as Ctx).get("user").id,
    mayDangerous: (c) => mayDangerous(c as Ctx),
    activeTeam: (c) => (c as Ctx).get("team").id,
    revalidate(raw: Context) {
      const c = raw as Ctx;
      const sessionId = c.get("sessionId");
      const teamId = c.get("team").id;
      const userId = c.get("user").id;
      const role = c.get("team").role;
      return async () => {
        const live = await db.execute<{ live: boolean }>(
          sql`SELECT EXISTS (SELECT 1 FROM sessions WHERE id = ${sessionId}
                              AND expires_at > now()) AS live`,
        );
        if (live.rows[0]?.live !== true) return false;
        const now = await getMembership(db, teamId, userId);
        // A changed role changes who may edit a team agent: end, the client reconnects.
        return now === role && teamRoleAllows(now, "team.chat");
      };
    },
  });

  app.post("/:id/make-team-owned", async (c) => {
    if (delegationOf(c) !== undefined)
      return c.json(
        {
          code: "member_session_required",
          message: "Only the member makes an agent team-owned, in the agent builder.",
        },
        403,
      );
    const agent = await visible(c);
    if (!agent || agent.scope !== "personal") return notFound(c);
    if (!agentAccess(actorOf(c), agent).edit || !canCreateAgent(c.get("team").role, "team"))
      return c.json(
        { code: "forbidden", message: "Your team role doesn't allow team agents." },
        403,
      );
    const result = await makeTeamOwned(db, {
      agentId: agent.id,
      userId: c.get("user").id,
      teamId: c.get("team").id,
    });
    if (!result.ok) {
      const [status, message] = OWNER_SWITCH_ERRORS[result.error];
      const code = result.error === "not_found" ? "agent_not_found" : result.error;
      return c.json({ code, message }, status as 409);
    }
    return agentResponse(c, result.agent, agentAccess(actorOf(c), result.agent));
  });

  return app;
}
