import { Hono } from "hono";
import type { FolderChangesResponse } from "@kaiju/protocol";
import { type TeamVariables } from "../../authz/middleware.js";
import { delegationOf } from "../../kaiju-mcp/delegation.js";
import { folderChanges, isGoneMeanwhile, openFolder } from "../../projects/folder-visits.js";
import { failure, type ProjectContext, type ProjectKit } from "./shared.js";

/**
 * What changed in a shared folder since the caller last opened it (KOBE-1207, UI8). About the
 * signed-in member only, in person: an agent reading a folder for them has not shown it to them.
 * A project has no marks (404).
 */
export function folderChangeRoutes(kit: ProjectKit): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const { viewerOf, withProject } = kit;

  const changes = async (c: ProjectContext, opens: boolean) => {
    if (delegationOf(c) !== undefined) {
      return c.json(
        {
          code: "member_session_required",
          message: "Only a member has New and Updated marks.",
        },
        403,
      );
    }
    try {
      return await withProject(c, "view", async (tx, { project }) => {
        if (project.kind !== "folder") return failure(c, "not_found");
        const member = viewerOf(c);
        if (opens) await openFolder(tx, member, project.id);
        const files = await folderChanges(tx, member, project.id);
        return c.json({ files } satisfies FolderChangesResponse);
      });
    } catch (err) {
      if (isGoneMeanwhile(err)) return failure(c, "not_found");
      throw err;
    }
  };

  app.get("/:id/changes", (c) => changes(c, false));
  app.post("/:id/opened", (c) => changes(c, true));
  return app;
}
