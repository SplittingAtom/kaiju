import { Hono } from "hono";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { notFound, readJson } from "../http/request.js";
import { AgentQuestionError, answerQuestion } from "../agent-questions/service.js";
import { uuidSchema } from "../threads/schemas.js";

/**
 * Agent questions (KOBE-1169, `ask_user`), team-scoped: the run's member answers the questions the
 * agent asked, on their card in the conversation.
 *
 * - `POST /v1/agent-questions/{id}` `{action: answer|skip, answers?}` — answers (`answers` keyed
 *   by question id, checked against the stored questions) or skips ("let the agent decide") a
 *   pending question; answers `{question_id, status, by, expires_at, answered_at}`. Anyone but the
 *   run's member gets 404; an answered, expired or ended one 409 (its view in `question`);
 *   answers that do not fit 400.
 */
export function agentQuestionRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));

  app.post("/:id", async (c) => {
    const id = uuidSchema.safeParse(c.req.param("id"));
    if (!id.success)
      return notFound(c, "not_found", "There is no such question for you to answer.");
    try {
      const view = await answerQuestion(
        { db: deps.database.db },
        { teamId: c.get("team").id, userId: c.get("user").id },
        id.data,
        await readJson(c, null),
      );
      return c.json(view);
    } catch (err) {
      if (err instanceof AgentQuestionError) {
        return c.json(
          {
            code: err.code,
            message: err.message,
            ...(err.view === undefined ? {} : { question: err.view }),
          },
          err.status,
        );
      }
      throw err;
    }
  });

  return app;
}
