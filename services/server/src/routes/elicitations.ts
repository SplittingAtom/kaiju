import { Hono } from "hono";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { notFound, readJson } from "../http/request.js";
import { answerElicitation, ElicitationError } from "../mcp/elicitation/service.js";
import { uuidSchema } from "../threads/schemas.js";

/**
 * Connector input requests (KOBE-986, MCP-4), team-scoped: the run's member answers a request a
 * connector made during a tool call, on its card in the conversation.
 *
 * - `POST /v1/elicitations/{id}` `{action: accept|decline|cancel, content?}` — answers a pending
 *   request (`content` only to accept a form, checked against its fields); answers
 *   `{elicitation_id, status, by, expires_at}`. Anyone but the run's member gets 404; an answered,
 *   expired or ended one 409; answers that do not fit 400.
 */
export function elicitationRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));

  app.post("/:id", async (c) => {
    const id = uuidSchema.safeParse(c.req.param("id"));
    if (!id.success) return notFound(c, "not_found", "There is no such request for you to answer.");
    try {
      const view = await answerElicitation(
        { db: deps.database.db },
        { teamId: c.get("team").id, userId: c.get("user").id },
        id.data,
        await readJson(c, null),
      );
      return c.json(view);
    } catch (err) {
      if (err instanceof ElicitationError) {
        return c.json({ code: err.code, message: err.message }, err.status);
      }
      throw err;
    }
  });

  return app;
}
