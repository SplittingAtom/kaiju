import { Hono, type Context } from "hono";
import { z } from "zod";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import {
  listGrantsWithRefresh,
  putGrant,
  putGrantSchema,
  removeGrant,
  type GrantSummary,
} from "../connectors/grants.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, notFound, param, parseBody } from "../http/request.js";

const idSchema = z.uuid();

/** The only shape of a grant any API returns: no key, no ciphertext. */
const summaryBody = (g: GrantSummary) => ({
  connector_id: g.connectorId,
  hint: g.hint,
  kind: g.kind,
  expires_at: g.expiresAt?.toISOString() ?? null,
  created_at: g.createdAt.toISOString(),
  updated_at: g.updatedAt.toISOString(),
});

const notAvailable = (c: Context) =>
  c.json(
    { code: "connector_not_available", message: "That connector is not enabled for your team." },
    404,
  );

/**
 * A user's own connector API keys (`/v1/connector-grants`, KOBE-108; D27: no shared team
 * credentials). The key goes in on PUT and never comes back: responses carry a masked hint and
 * timestamps only. Every request acts on the caller's own grants in the active team.
 *
 * GET    /                 → 200 `{grants: [{connector_id, hint, kind, expires_at, refreshable, more_access,
 *                          created_at, updated_at}]}`
 * PUT    /{connector_id}   `{api_key}` → 200 `{grant}` (201 when new); 404 not enabled;
 *                          422 `not_api_key`; 409 `provided_by_site` (the connector uses
 *                          its site-wide key, KOBE-303); 503 when the site has no envelope key
 * DELETE /{connector_id}   → 204; 404 when there is no key
 */
export function connectorGrantRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));
  app.use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/", async (c) => {
    const grants = await listGrantsWithRefresh(
      db,
      deps.envelope,
      c.get("team").id,
      c.get("user").id,
      deps.mcp.oauthRefresh !== undefined,
    );
    // `refreshable` (KOBE-835): an OAuth grant Kaiju renews by itself, so a past `expires_at` is
    // not an expired sign-in. Always false for API keys.
    return c.json({
      grants: grants.map((g) => ({
        ...summaryBody(g),
        refreshable: g.refreshable,
        more_access: g.moreAccess,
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
    if (!deps.envelope) {
      return c.json(
        { code: "credentials_unavailable", message: "This site cannot store credentials yet." },
        503,
      );
    }
    const subject = { teamId: c.get("team").id, userId: c.get("user").id, connectorId: id.data };
    const result = await putGrant(db, deps.envelope, subject, body.api_key);
    if (!result.ok) {
      if (result.failure === "not_available") return notAvailable(c);
      if (result.failure === "provided_by_site") {
        return c.json(
          {
            code: "provided_by_site",
            message: "Your organization provides the key for this connector; you need none.",
          },
          409,
        );
      }
      return c.json(
        { code: "not_api_key", message: "That connector does not use an API key." },
        422,
      );
    }
    // A user's key never probes or pins: pins are site-wide trust (site admins only).
    return c.json({ grant: summaryBody(result.grant) }, result.replaced ? 200 : 201);
  });

  app.delete("/:connectorId", async (c) => {
    const id = param(c, "connectorId", idSchema);
    if (!id.success) return notAvailable(c);
    const removed = await removeGrant(db, {
      teamId: c.get("team").id,
      userId: c.get("user").id,
      connectorId: id.data,
    });
    return removed ? c.body(null, 204) : notFound(c, "not_found", "No key stored.");
  });

  return app;
}
