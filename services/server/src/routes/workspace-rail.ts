import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, parseBody } from "../http/request.js";
import {
  WORKSPACE_RAIL_MAX_BODY,
  readWorkspaceRailLayout,
  storeWorkspaceRailLayout,
  workspaceRailLayoutSchema,
} from "../workspace-rail/layout.js";

/**
 * `GET/PUT /v1/team/workspace-rail` (KOBE-1129, WR-3): the caller's own Workspace Rail layout in
 * the active Workspace (open sections and their heights), any member (`team.read`). Only ever
 * the session member's row: there is no member id to name. `layout: null` until they change it.
 */
export function workspaceRailRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  app.get("/", requireTeamPermission("team.read"), async (c) =>
    c.json({ layout: await readWorkspaceRailLayout(db, c.get("team").id, c.get("user").id) }),
  );

  app.put(
    "/",
    requireTeamPermission("team.read"),
    bodyLimit({
      maxSize: WORKSPACE_RAIL_MAX_BODY,
      onError: (c) =>
        c.json({ code: "payload_too_large", message: "The rail layout is too large." }, 413),
    }),
    async (c) => {
      const body = await parseBody(c, workspaceRailLayoutSchema);
      if (!body) {
        return invalidRequest(
          c,
          "Send open (section ids) and sizes (section id to a share between 0.05 and 100).",
        );
      }
      const layout = await storeWorkspaceRailLayout(db, c.get("team").id, c.get("user").id, body);
      return c.json({ layout });
    },
  );
  return app;
}
