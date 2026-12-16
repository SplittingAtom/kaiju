import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import { putGrantSchema } from "../connectors/grants.js";
import { DEFAULT_TIMEOUT_MS } from "../connectors/oauth/http.js";
import { kaijuOrigin } from "../connectors/oauth/client.js";
import { startFlow } from "../connectors/oauth/flow.js";
import {
  listSiteCredentials,
  promoteGrant,
  putSiteCredential,
  removeSiteCredential,
  type SiteCredentialSummary,
} from "../connectors/site-credentials.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, notFound, param, parseBody } from "../http/request.js";
import { hitRateLimit } from "../rate-limit.js";
import { OAUTH_START_RATE } from "./connector-oauth.js";

const idSchema = z.uuid();

/** The only shape of a Site credential any API returns: no key, no token, no ciphertext. */
const summaryBody = (s: SiteCredentialSummary) => ({
  connector_id: s.connectorId,
  hint: s.hint,
  kind: s.kind,
  expires_at: s.expiresAt?.toISOString() ?? null,
  created_at: s.createdAt.toISOString(),
  updated_at: s.updatedAt.toISOString(),
});

const notAvailable = (c: Context) =>
  c.json(
    {
      code: "connector_not_available",
      message: "That connector is not enabled in any of your Workspaces.",
    },
    404,
  );
const providedBySite = (c: Context) =>
  c.json(
    {
      code: "provided_by_site",
      message: "Your organization provides the key for this connector; you need none.",
    },
    409,
  );
const unavailable = (c: Context) =>
  c.json(
    { code: "credentials_unavailable", message: "This site cannot store credentials yet." },
    503,
  );

/**
 * A member's own Site credentials (`/v1/site-credentials`, KOBE-934): one API key or OAuth sign-in
 * per connector, used in every Workspace that enables the connector unless that Workspace has the
 * member's own credential or requires one. Every request acts on the signed-in member's own rows
 * only (the user id comes from the session, never from the request); the secret goes in and never
 * comes back. The active Workspace is needed for `promote` (its credential is copied) and for the
 * OAuth start (the flow is checked against it); the rest is the same in every Workspace.
 *
 * GET    /                         → 200 `{credentials: [{connector_id, hint, kind, expires_at,
 *                                   refreshable, more_access, created_at, updated_at}]}`
 * PUT    /{connector_id}           `{api_key}` → 201 new / 200 replaced `{credential}`; 404 not
 *                                   enabled in any of the member's Workspaces; 422 `not_api_key`;
 *                                   409 `provided_by_site`; 503 no envelope key
 * DELETE /{connector_id}           → 204; 404 when there is none
 * POST   /{connector_id}/promote   → 201 `{credential, moved}`: copies the member's API key in
 *                                   the active Workspace, or MOVES an OAuth sign-in (`moved: true`,
 *                                   the Workspace copy is removed); 404 `not_found` (none there);
 *                                   409 `site_credential_exists`
 * POST   /{connector_id}/oauth/start → 200 `{authorization_url}`: signs in for every Workspace;
 *                                   the callback (`/v1/connector-grants/oauth/callback`) stores it
 */
export function siteCredentialRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));
  app.use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/", async (c) => {
    const credentials = await listSiteCredentials(
      db,
      deps.envelope,
      c.get("user").id,
      deps.mcp.oauthRefresh !== undefined,
    );
    return c.json({
      credentials: credentials.map((s) => ({
        ...summaryBody(s),
        refreshable: s.refreshable,
        more_access: s.moreAccess,
      })),
    });
  });

  app.put("/:connectorId", async (c) => {
    const id = param(c, "connectorId", idSchema);
    if (!id.success) return notAvailable(c);
    const body = await parseBody(c, putGrantSchema);
    if (!body) {
      return invalidRequest(c, "Send the API key as api_key (8 to 2048 visible characters).");
    }
    if (!deps.envelope) return unavailable(c);
    const result = await putSiteCredential(
      db,
      deps.envelope,
      { userId: c.get("user").id, connectorId: id.data },
      body.api_key,
    );
    if (!result.ok) {
      if (result.failure === "not_available") return notAvailable(c);
      if (result.failure === "provided_by_site") return providedBySite(c);
      return c.json(
        { code: "not_api_key", message: "That connector does not use an API key." },
        422,
      );
    }
    return c.json({ credential: summaryBody(result.credential) }, result.replaced ? 200 : 201);
  });

  app.delete("/:connectorId", async (c) => {
    const id = param(c, "connectorId", idSchema);
    if (!id.success) return notFound(c, "not_found", "No Site credential stored.");
    const removed = await removeSiteCredential(db, {
      userId: c.get("user").id,
      connectorId: id.data,
    });
    return removed ? c.body(null, 204) : notFound(c, "not_found", "No Site credential stored.");
  });

  app.post("/:connectorId/promote", async (c) => {
    const id = param(c, "connectorId", idSchema);
    if (!id.success) return notFound(c, "not_found", "No credential in this Workspace.");
    if (!deps.envelope) return unavailable(c);
    const result = await promoteGrant(db, deps.envelope, {
      teamId: c.get("team").id,
      userId: c.get("user").id,
      connectorId: id.data,
    });
    if (result.ok) {
      return c.json({ credential: summaryBody(result.credential), moved: result.moved }, 201);
    }
    if (result.failure === "no_grant") {
      return notFound(c, "not_found", "No credential in this Workspace.");
    }
    if (result.failure === "exists") {
      return c.json(
        {
          code: "site_credential_exists",
          message: "You already have a credential for all Workspaces. Remove it first.",
        },
        409,
      );
    }
    if (result.failure === "provided_by_site") return providedBySite(c);
    return notAvailable(c);
  });

  app.post("/:connectorId/oauth/start", async (c) => {
    const id = param(c, "connectorId", idSchema);
    if (!id.success) return notAvailable(c);
    if (!(await hitRateLimit(db, `oauth-start:${c.get("user").id}`, OAUTH_START_RATE))) {
      return c.json(
        {
          code: "rate_limited",
          message: "Too many connection attempts. Try again in a few minutes.",
        },
        429,
      );
    }
    if (!deps.envelope) return unavailable(c);
    const result = await startFlow(
      {
        db,
        envelope: deps.envelope,
        io: { policy: deps.connectorUrlPolicy, timeoutMs: DEFAULT_TIMEOUT_MS },
        kaiju: kaijuOrigin(deps.publicUrl),
        now: () => new Date(),
      },
      { teamId: c.get("team").id, userId: c.get("user").id, connectorId: id.data },
      "me",
      "site",
    );
    if (result.ok) return c.json({ authorization_url: result.authorizationUrl });
    if (result.failure === "not_available") return notAvailable(c);
    if (result.failure === "not_oauth") {
      return c.json({ code: "not_oauth", message: "That connector does not use OAuth." }, 422);
    }
    return c.json(
      {
        code: result.failure,
        message: "Could not start the sign-in with this connector's authorization server.",
      },
      result.failure === "oauth_unreachable" ? 502 : 422,
    );
  });

  return app;
}
