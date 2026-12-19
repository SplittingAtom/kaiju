import { Hono, type Context } from "hono";
import { withTeam } from "@kaiju/db";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { requestCancel, threadTasks } from "../mcp/tasks/store.js";
import { viewerProjectIds } from "../threads/references.js";
import { findThread } from "../threads/repository.js";
import { uuidSchema } from "../threads/schemas.js";
import { invalidRequest, notFound, param } from "../http/request.js";

/**
 * Parked connector tasks of a conversation (KOBE-987, MCP-5; TK-1), visible like the thread
 * (`findThread`: its owner, and readers once shared):
 *
 * - `GET /v1/threads/{id}/connector-tasks` → `{tasks}`: each task's state for its tool card
 *   (newest 200, oldest first). Ids, states and the connector's short status line only.
 * - `POST /v1/threads/{id}/connector-tasks/{task}/cancel` → 202 `{state: "cancelling"}`: the
 *   thread's owner stops an open task; the poller sends `tasks/cancel` at its next tick (audited
 *   `mcp.task.cancelled`). 403 `not_owner` for a reader; 404 when there is no such open task.
 */
export function connectorTaskRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));
  app.use("/:id/connector-tasks/*", noStore);
  app.use("/:id/connector-tasks", noStore);

  const viewerOf = async (
    c: Context<{ Variables: TeamVariables }>,
    tx: Parameters<Parameters<typeof withTeam>[2]>[0],
  ) => {
    const teamId = c.get("team").id;
    const userId = c.get("user").id;
    return { teamId, userId, projectIds: await viewerProjectIds(tx, teamId, userId) };
  };

  app.get("/:id/connector-tasks", async (c) => {
    const id = param(c, "id", uuidSchema);
    if (!id.success) return invalidRequest(c);
    const teamId = c.get("team").id;
    const found = await withTeam(db, teamId, async (tx) => {
      if (!(await findThread(tx, await viewerOf(c, tx), id.data))) return null;
      return threadTasks(tx, teamId, id.data);
    });
    if (!found) return notFound(c, "thread_not_found", "No thread with that id.");
    return c.json({ tasks: found });
  });

  app.post("/:id/connector-tasks/:task/cancel", async (c) => {
    const id = param(c, "id", uuidSchema);
    const task = param(c, "task", uuidSchema);
    if (!id.success || !task.success) return invalidRequest(c);
    const teamId = c.get("team").id;
    const outcome = await withTeam(db, teamId, async (tx) => {
      const found = await findThread(tx, await viewerOf(c, tx), id.data);
      if (!found) return "thread_not_found" as const;
      if (found.access !== "owner") return "not_owner" as const;
      const marked = await requestCancel(tx, teamId, id.data, task.data, "member", new Date());
      return marked ? ("cancelling" as const) : ("not_found" as const);
    });
    if (outcome === "thread_not_found") {
      return notFound(c, "thread_not_found", "No thread with that id.");
    }
    if (outcome === "not_owner") {
      return c.json(
        { code: "not_owner", message: "Only the conversation's owner can stop it." },
        403,
      );
    }
    if (outcome === "not_found") {
      return notFound(c, "task_not_found", "No running task with that id in this thread.");
    }
    return c.json({ state: "cancelling" }, 202);
  });

  return app;
}

async function noStore(c: Context, next: () => Promise<void>): Promise<void> {
  await next();
  c.header("Cache-Control", "no-store");
}
