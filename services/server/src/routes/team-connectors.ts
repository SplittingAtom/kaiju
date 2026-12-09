import { Hono } from "hono";
import { z } from "zod";
import { KAIJU_MCP_TEAM_LEVELS, withTeam } from "@kaiju/db";
import { PRE_RENAME_SEGMENT } from "@kaiju/protocol";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import {
  disableTeamConnector,
  listTeamConnectors,
  setMemberSiteCredentials,
  setTeamConnector,
} from "../connectors/team-store.js";
import {
  grantAppTool,
  grantBodySchema,
  revokeAppTool,
  type GrantError,
} from "../connectors/app-grants.js";
import { readKaijuTeamConnector, setKaijuTeamLevel } from "../kaiju-mcp/switches.js";
import { invalidRequest, param, parseBody } from "../http/request.js";

const exposureSchema = z.enum(["read_only", "all", "custom"]);

export const bodySchema = z
  .strictObject({
    exposure: exposureSchema,
    /** Pi tool names; custom exposure only. */
    enabled_tools: z.array(z.string().max(256)).max(1000).optional(),
    /**
     * KOBE-621: the team's exposure as the caller saw it (`off`: not enabled); another one is a 409
     * `changed_since_approval` (a Kaiju MCP write's approved before-state).
     */
    expected_exposure: z.enum(["off", "read_only", "all", "custom"]).optional(),
  })
  .refine((b) => (b.exposure === "custom") === (b.enabled_tools !== undefined), {
    message: "enabled_tools is required for custom exposure and not allowed otherwise",
  });

/** KOBE-934: the team's switch for members' Site credentials. */
export const memberSiteCredentialsSchema = z.strictObject({ enabled: z.boolean() });

export const kaijuLevelSchema = z.strictObject({
  level: z.enum(KAIJU_MCP_TEAM_LEVELS),
  /** The level as the caller saw it; another one is a 409 `changed_since_approval`. */
  expected_level: z.enum(KAIJU_MCP_TEAM_LEVELS).optional(),
});

const MESSAGES = {
  not_found: [404, "connector_not_found", "That connector is not registered."],
  connector_disabled: [409, "connector_disabled", "The site admin has disabled that connector."],
  unknown_tool: [422, "unknown_tool", "Pick only tools the connector lists (not drifted ones)."],
  changed_since_approval: [
    409,
    "changed_since_approval",
    "The team's exposure changed meanwhile; nothing was changed.",
  ],
} as const;

const GRANT_ERRORS: Readonly<Record<GrantError, readonly [404 | 409 | 422, string]>> = {
  not_enabled: [404, "The team has not enabled that connector."],
  unknown_tool: [422, "The connector has no such approved tool."],
  read_only_tool: [422, "Apps may already call read-only tools; nothing to grant."],
  not_app_visible: [422, "That tool is not offered to apps."],
  not_exposed: [
    409,
    "The team's exposure does not include that tool, so a grant would do nothing. Expose it first.",
  ],
  unknown_app: [422, "The connector has no such approved app."],
  confirm_required: [
    409,
    "That tool may delete or overwrite data (or does not say it cannot). Confirm to grant it.",
  ],
};

/**
 * Team connectors (`/v1/team/connectors`, spec D27, KOBE-104). Members see the registered
 * connectors and what the team enabled; team admins enable one with an exposure, or disable it.
 * Off by default. Enforcement at the MCP proxy is KOBE-106.
 */
export function teamConnectorsRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  app.get("/", requireTeamPermission("team.read"), async (c) =>
    c.json({ connectors: await listTeamConnectors(db, c.get("team").id) }),
  );

  /**
   * The built-in Kaiju connector (KOBE-623, spec kobe-admin-mcp §6, KA5): the site switch and the
   * team's level (`docs` default, `read`, `read_write`). Registered before `/:id`.
   */
  // Served under its pre-rename path and response key too for one release (KOBE-826), so a web
  // pod of the release before the rename keeps working during a rolling upgrade (KOBE-754).
  for (const [path, key] of [
    ["/kaiju", "kaiju"],
    [`/${PRE_RENAME_SEGMENT}`, PRE_RENAME_SEGMENT],
  ] as const) {
    app.get(path, requireTeamPermission("team.read"), async (c) => {
      const teamId = c.get("team").id;
      return c.json({
        [key]: await withTeam(db, teamId, (tx) => readKaijuTeamConnector(tx, teamId)),
      });
    });

    app.put(path, requireTeamPermission("team.connectors.manage"), async (c) => {
      const body = await parseBody(c, kaijuLevelSchema);
      if (!body) {
        return invalidRequest(c, 'Send {"level": "docs" | "read" | "read_write"}.');
      }
      const teamId = c.get("team").id;
      const set = await setKaijuTeamLevel(db, teamId, body.level, body.expected_level);
      if (!set.ok) {
        return c.json(
          { code: "changed_since_approval", message: "The team's Kaiju level changed meanwhile." },
          409,
        );
      }
      return c.json({
        [key]: await withTeam(db, teamId, (tx) => readKaijuTeamConnector(tx, teamId)),
      });
    });
  }

  app.put("/:id", requireTeamPermission("team.connectors.manage"), async (c) => {
    const id = param(c, "id", z.uuid());
    if (!id.success) return c.json(notFound(), 404);
    const body = await parseBody(c, bodySchema);
    if (!body) {
      return invalidRequest(
        c,
        'Send {"exposure": "read_only" | "all"} or {"exposure": "custom", "enabled_tools": [...]}.',
      );
    }
    const result = await setTeamConnector(
      db,
      c.get("team").id,
      id.data,
      {
        exposure: body.exposure,
        enabledTools: body.enabled_tools ?? [],
        expectedExposure: body.expected_exposure,
      },
      c.get("user").id,
    );
    if (result.ok) return c.json({ connector: result.connector });
    const [status, code, message] = MESSAGES[result.error];
    return c.json({ code, message }, status);
  });

  // KOBE-934: "Members may use their Site credential" for an enabled connector.
  app.put(
    "/:id/member-site-credentials",
    requireTeamPermission("team.connectors.manage"),
    async (c) => {
      const id = param(c, "id", z.uuid());
      if (!id.success) return c.json(notFound(), 404);
      const body = await parseBody(c, memberSiteCredentialsSchema);
      if (!body) return invalidRequest(c, 'Send {"enabled": true} or {"enabled": false}.');
      const result = await setMemberSiteCredentials(db, c.get("team").id, id.data, body.enabled);
      if (result === "not_enabled") {
        return c.json(
          { code: "connector_not_found", message: "The team has not enabled that connector." },
          404,
        );
      }
      return c.json({ connector: result });
    },
  );

  // KOBE-642: let one app (template) of the connector call one write tool.
  app.put("/:id/app-grants", requireTeamPermission("team.connectors.manage"), async (c) => {
    const id = param(c, "id", z.uuid());
    if (!id.success) return c.json(notFound(), 404);
    const body = await parseBody(c, grantBodySchema);
    if (!body) {
      return invalidRequest(
        c,
        'Send {"template_uri": "ui://...", "tool": "...", "confirm": true}.',
      );
    }
    const result = await grantAppTool(db, c.get("team").id, id.data, body, c.get("user").id);
    if (result.ok) return c.json({ grant: result.grant });
    const [status, message] = GRANT_ERRORS[result.error];
    return c.json({ code: result.error, message }, status);
  });

  app.delete(
    "/:id/app-grants/:grantId",
    requireTeamPermission("team.connectors.manage"),
    async (c) => {
      const id = param(c, "id", z.uuid());
      const grantId = param(c, "grantId", z.uuid());
      if (!id.success || !grantId.success) return c.json(notFound(), 404);
      const removed = await revokeAppTool(db, c.get("team").id, id.data, grantId.data);
      return removed
        ? c.body(null, 204)
        : c.json({ code: "not_found", message: "No such app grant." }, 404);
    },
  );

  app.delete("/:id", requireTeamPermission("team.connectors.manage"), async (c) => {
    const id = param(c, "id", z.uuid());
    if (!id.success) return c.json(notFound(), 404);
    // `?expectedExposure=` (KOBE-621): disable only while the exposure is still this one.
    const expectedRaw = c.req.query("expectedExposure");
    const expected = expectedRaw === undefined ? undefined : exposureSchema.safeParse(expectedRaw);
    if (expected !== undefined && !expected.success) return invalidRequest(c);
    const removed = await disableTeamConnector(db, c.get("team").id, id.data, expected?.data);
    if (removed === "changed_since_approval") {
      const [status, code, message] = MESSAGES.changed_since_approval;
      return c.json({ code, message }, status);
    }
    return removed
      ? c.body(null, 204)
      : c.json({ code: "not_enabled", message: "The team has not enabled that connector." }, 404);
  });

  return app;
}

function notFound() {
  const [, code, message] = MESSAGES.not_found;
  return { code, message };
}
