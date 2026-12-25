import { Hono } from "hono";
import { z } from "zod";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import { setTeamResourcesEnabled, teamResources } from "../connectors/resource-store.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, param, parseBody } from "../http/request.js";

/**
 * Connector resources in a Workspace (`/v1/connector-resources`, KOBE-1119, RS-1; CR-3): each
 * enabled connector with the Site switch and the Workspace's own switch. Resources are on in a
 * Workspace with the connector (once a Site admin turned them on); a Workspace admin can turn
 * them off. Changes are audited (`mcp.connector.resources_team_changed`).
 */
export const teamResourcesSchema = z.strictObject({ enabled: z.boolean() });
const idSchema = z.uuid();

export function connectorResourcesRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  app.get("/", requireTeamPermission("team.read"), async (c) => {
    const rows = await teamResources(db, c.get("team").id);
    return c.json({
      connectors: rows.map((r) => ({
        connector_id: r.connectorId,
        connector_name: r.connectorName,
        site_enabled: r.siteEnabled,
        enabled: r.enabled,
      })),
    });
  });

  app.put("/:connectorId", requireTeamPermission("team.connectors.manage"), async (c) => {
    const id = param(c, "connectorId", idSchema);
    const body = await parseBody(c, teamResourcesSchema);
    if (!body) return invalidRequest(c, "Send enabled (true or false).");
    const done =
      id.success && (await setTeamResourcesEnabled(db, c.get("team").id, id.data, body.enabled));
    if (!done) {
      return c.json(
        {
          code: "connector_not_enabled",
          message: "Enable the connector for this workspace first.",
        },
        404,
      );
    }
    return c.json({ enabled: body.enabled });
  });

  return app;
}
