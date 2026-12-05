import { Hono } from "hono";
import { type TeamVariables } from "../../authz/middleware.js";
import { encodeActivityCursor } from "../../threads/cursor.js";
import {
  bulkTrash,
  bulkTrashBodySchema,
  idleThreadsQuerySchema,
  listIdleThreads,
} from "../../threads/cleanup.js";
import { invalidRequest, parseBody } from "../../http/request.js";
import { cursorParam, fail, parseQuery, type ThreadKit } from "./shared.js";

/**
 * Clean up dormant threads (KOBE-902): the caller's own idle threads in a place of the Threads
 * panel, and the bulk move to Trash of the ones they ticked. Mounted before `/:id`.
 */
export function threadCleanupRoutes(kit: ThreadKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { deps, asViewer } = kit;

  app.get("/idle", async (c) => {
    const query = parseQuery(c, idleThreadsQuerySchema);
    if (!query) {
      return invalidRequest(
        c,
        "Give idle_days (1 to 3650) and place (current, archived or a folder id).",
      );
    }
    const cursor = cursorParam(query.cursor);
    if (cursor === undefined) return fail(c, "invalid_cursor");
    const page = await asViewer(c, (tx, viewer) =>
      listIdleThreads(tx, viewer, { ...query, cursor }),
    );
    return c.json({
      threads: page.items,
      next_cursor: page.next ? encodeActivityCursor(page.next) : null,
    });
  });

  app.post("/trash", async (c) => {
    const body = await parseBody(c, bulkTrashBodySchema);
    if (!body) return invalidRequest(c, "Give thread_ids: 1 to 500 thread ids.");
    const { moved, ...result } = await asViewer(c, (tx, viewer) =>
      bulkTrash(tx, viewer, body.thread_ids),
    );
    // MT1: trashing the last conversation in a project unmounts it.
    if (moved > 0) await deps.projectMounts.reconcileUser(c.get("team").id, c.get("user").id);
    return c.json(result);
  });

  return app;
}
