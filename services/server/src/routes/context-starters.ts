import { Hono } from "hono";
import {
  contextStarterHideBodySchema,
  contextStartersRequestSchema,
  contextStartersResponseSchema,
  contextStartersWorkspaceBodySchema,
} from "@kaiju/protocol";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, parseBody } from "../http/request.js";
import {
  readMember,
  readWorkspaceContextStarters,
  setHidden,
  setWorkspaceContextStarters,
} from "../context-starters/settings.js";

const REFUSALS = {
  disabled: {
    status: 403,
    message: "Suggestions for attachments are off here (site, Workspace or your own setting).",
  },
  unknown_artifact: {
    status: 404,
    message: "One of the attachments is not available to you. Remove it and attach it again.",
  },
  rate_limited: {
    status: 429,
    message: "Too many suggestion requests. Wait a moment.",
  },
} as const;

/**
 * `POST /v1/context-starters` (KOBE-1001, spec smart-starters 7.3, contract `@kaiju/protocol`
 * context-starters.ts): chips for the files and objects attached to a new conversation, any
 * member of the active Workspace (`team.read`).
 */
export function contextStarterChipsRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.use(requireTeam(deps));
  app.post("/", requireTeamPermission("team.read"), async (c) => {
    const body = await parseBody(c, contextStartersRequestSchema);
    if (!body) {
      return invalidRequest(
        c,
        "Send agentId (uuid or null), stage (template or model) and 1 to 20 artifacts.",
      );
    }
    const out = await deps.contextStarters.serve(
      { teamId: c.get("team").id, userId: c.get("user").id },
      body,
    );
    if (!out.ok) {
      const refusal = REFUSALS[out.code];
      return c.json({ code: out.code, message: refusal.message }, refusal.status);
    }
    return c.json(contextStartersResponseSchema.parse(out.response));
  });
  return app;
}

/**
 * Settings of the active Workspace (`/v1/team/context-starters`, KOBE-1001, CS-4). `GET /`: the
 * Workspace switch with the Site setting (any member). `PUT /`: Workspace admins
 * (`team.models.manage`: the feature spends members' model budgets); turning off deletes the
 * Workspace's cached suggestions; audited. `GET/PUT /hide`: the caller's own hide (any member;
 * audited), with whether the feature is on for the Workspace.
 */
export function contextStartersSettingsRoutes(
  deps: ServerDeps,
): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));

  app.get("/", requireTeamPermission("team.read"), async (c) =>
    c.json(await readWorkspaceContextStarters(db, c.get("team").id)),
  );

  app.put("/", requireTeamPermission("team.models.manage"), async (c) => {
    const body = await parseBody(c, contextStartersWorkspaceBodySchema);
    if (!body) return invalidRequest(c, "Send enabled (true or false).");
    return c.json(await setWorkspaceContextStarters(db, c.get("team").id, body.enabled));
  });

  app.get("/hide", requireTeamPermission("team.read"), async (c) =>
    c.json(await readMember(db, c.get("team").id, c.get("user").id)),
  );

  app.put("/hide", requireTeamPermission("team.read"), async (c) => {
    const body = await parseBody(c, contextStarterHideBodySchema);
    if (!body) return invalidRequest(c, "Send hidden (true or false).");
    return c.json(await setHidden(db, c.get("team").id, c.get("user").id, body.hidden));
  });

  return app;
}
