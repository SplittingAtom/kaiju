import type { Context } from "hono";
import { Hono } from "hono";
import { z } from "zod";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, parseBody } from "../http/request.js";
import { delegationOf } from "../kaiju-mcp/delegation.js";
import {
  answerAgentSuggestion,
  checkAgentSuggestion,
  readSuggestionSetting,
  writeSuggestionSetting,
} from "../agents/suggestions/service.js";
import { SUGGESTION_ITEMS_MAX } from "../agents/suggestions/reads.js";

export const agentSuggestionCheckSchema = z.strictObject({ runId: z.uuid() });
export const agentSuggestionAnswerSchema = z.strictObject({
  answer: z.enum(["build", "not_now", "never"]),
  itemIds: z.array(z.uuid()).max(SUGGESTION_ITEMS_MAX).default([]),
});
export const agentSuggestionSettingSchema = z.strictObject({ enabled: z.boolean() });

/**
 * Agent suggestions from the member's own memory (`/v1/me/agent-suggestions`, KOBE-1036, Agent
 * builder 5.13, AB-17), in the active Workspace:
 *
 * - `POST /check`    after an interactive turn on screen ends: `{ offer }` or `{ offer: null }`
 * - `POST /answer`   Build it (returns the member's own notes for `/agent`), Not now, Don't suggest
 *                    again
 * - `GET|PUT /settings`  the My memory switch **Suggest agents from my memory**
 *
 * Member sessions only: a Kaiju MCP (agent) caller is refused, so no run can ask for, answer or
 * switch suggestions. Every answer is the same for "nothing to offer" (no reason leaks).
 */
export function meAgentSuggestionRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(async function memberSessionOnly(c, next) {
    const refused = memberOnly(c);
    if (refused) return refused;
    await next();
  });
  const actor = (c: Context<{ Variables: TeamVariables }>) => ({
    teamId: c.get("team").id,
    userId: c.get("user").id,
  });

  app.post("/check", requireTeamPermission("team.read"), async (c) => {
    const body = await parseBody(c, agentSuggestionCheckSchema);
    if (!body) return invalidRequest(c, "Send the runId of the turn that just ended.");
    const result = await checkAgentSuggestion(db, actor(c), body.runId);
    return c.json({ offer: result.offer });
  });

  app.post("/answer", requireTeamPermission("team.read"), async (c) => {
    const body = await parseBody(c, agentSuggestionAnswerSchema);
    if (!body)
      return invalidRequest(c, "Send answer (build, not_now or never) and the offer's itemIds.");
    const result = await answerAgentSuggestion(db, actor(c), body.answer, body.itemIds);
    if (!result.ok)
      return c.json({ code: "no_offer", message: "There is no agent suggestion to answer." }, 409);
    return c.json({ notes: result.notes });
  });

  app.get("/settings", requireTeamPermission("team.read"), async (c) =>
    c.json({ enabled: await readSuggestionSetting(db, c.get("user").id) }),
  );

  app.put("/settings", requireTeamPermission("team.read"), async (c) => {
    const body = await parseBody(c, agentSuggestionSettingSchema);
    if (!body) return invalidRequest(c, "Send enabled: true or false.");
    return c.json({ enabled: await writeSuggestionSetting(db, actor(c), body.enabled) });
  });

  return app;
}

const memberOnly = (c: Context): Response | null =>
  delegationOf(c) === undefined
    ? null
    : c.json(
        {
          code: "member_session_required",
          message: "Only the member answers agent suggestions, in Kaiju.",
        },
        403,
      );
