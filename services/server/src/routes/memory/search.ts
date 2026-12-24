import { Hono } from "hono";
import { withTeam } from "@kaiju/db";
import { MEMORY_SCOPES, memorySearchQuerySchema } from "@kaiju/protocol";
import { type TeamVariables } from "../../authz/middleware.js";
import { invalidRequest } from "../../http/request.js";
import { searchNotes } from "../../memory/note-search.js";
import { readSwitches } from "../../memory/switches.js";
import { hitSearchLimit } from "../../workspace-files/search-limit.js";
import { DISABLED, type MemoryKit } from "./shared.js";

/**
 * `GET /v1/memory/search` (KOBE-1059, spec memory-notes-view MN-9): the command palette's note
 * path search, scoped like the workspace file search. The viewer comes from the session, never the
 * request; one budget with the file search per member (429); paths and project names only. A
 * scope whose switches are off is skipped; both off answer 403 `memory_disabled`.
 */
export function memorySearchRoutes(kit: MemoryKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { db } = kit;

  app.get("/search", async (c) => {
    const query = memorySearchQuerySchema.safeParse(
      Object.fromEntries(new URL(c.req.url).searchParams),
    );
    if (!query.success) return invalidRequest(c, "That is not a valid search.");
    const viewer = { teamId: c.get("team").id, userId: c.get("user").id };
    if (!(await hitSearchLimit(db, viewer.userId))) {
      return c.json(
        { code: "rate_limited", message: "Too many searches. Wait a moment and try again." },
        429,
      );
    }
    const notes = await withTeam(db, viewer.teamId, async (tx) => {
      const { effective } = await readSwitches(tx, viewer.teamId);
      const on = MEMORY_SCOPES.filter((scope) => effective[scope]);
      if (on.length === 0) return undefined;
      return searchNotes(tx, viewer, on, query.data.q, query.data.limit);
    });
    if (notes === undefined) return c.json(DISABLED, 403);
    return c.json({ notes });
  });

  return app;
}
