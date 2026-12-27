import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import { APP_ID_PATTERN } from "../apps/app-id.js";
import { callApp, takeRateToken, type BrowserPrincipal } from "../apps/call.js";
import { appCallDepsFor } from "../apps/call-deps.js";
import { memberApp, memberAppHtml, memberApps, missingKeyApps, viewOf } from "../apps/catalog.js";
import { checkAppTool, needsAppGrant } from "../apps/decide.js";
import { appGrants } from "../apps/grants.js";
import { LINK_URL_MAX, openAppLink } from "../apps/open-link.js";
import { appFrameDocument, mayLoadAppFrame } from "../connectors/app-frame.js";
import { uuidSchema } from "../threads/schemas.js";
import type { ServerDeps } from "../deps.js";
import { invalidRequest, parseBody } from "../http/request.js";

/**
 * MCP Apps for members (KOBE-436, spec §6), under the browser principal: the signed-in member
 * and the active team (`X-Kaiju-Team` must match, re-verified on every request, so removal and
 * deactivation take effect at once), with `team.chat`. No thread, no run, no approvals.
 *
 * - `GET /v1/team/apps`: the member's live apps (MA8), never template bytes or credentials; each
 *   with its `icon` (KOBE-1134, `apps/app-icon.ts`): inline-safe SVG or a checked `data:` image
 *   from the connector's Icon URL, or null.
 * - `GET /v1/team/apps/:appId/template`: `{html, sha256, connectorId, uri}` as **JSON only**
 *   (MA4: `no-store`, `nosniff`, `default-src 'none'`), never `text/html`.
 * - `POST /v1/team/apps/:appId/calls {tool, arguments, thread_id?}`: `{result}` or `{error:
 *   {code, message}}`, decided and audited by `callApp`. A rail picker (KOBE-460) names the
 *   thread on screen in `thread_id`, which must be readable with the connector not off there.
 * - `GET /v1/team/apps/:appId/frame?team=&sha256=` (KOBE-437, spec MA4 as amended): the
 *   document of the app's iframe, the only `text/html` here, with `APP_FRAME_HEADERS` (CSP
 *   `sandbox allow-scripts`: an opaque origin even top-level, no network). Only pinned and
 *   approved bytes (`servedTemplate`), only the bytes the page names, only into a frame of
 *   Kaiju's own page, only for the team the page names (a frame cannot send `X-Kaiju-Team`).
 *   Separate from the admin preview route, which may show unapproved bytes.
 * - `GET /v1/team/apps/:appId/tools`: the bridge's `tools/list` (spec §7): the tools of the
 *   app's connector that pass `checkAppTool` (write tools only when granted to the app,
 *   KOBE-642), in MCP's shape, under the calls' rate limit.
 * - `POST /v1/team/apps/:appId/links {url, confirmed?, opened?}` (KOBE-656): the bridge's
 *   `ui/open-link`. `{decision: "open", host}` for an origin on the connector's link allowlist, or
 *   once the member `confirmed` another https URL; `{decision: "confirm", host}` otherwise. The
 *   browser reports a tab it opened with `opened: true`, which is audited (host only).
 * Frame documents start with `WEBRTC_GUARD` and the CSP carries `webrtc 'block'` (MEDIUM-2).
 */
export { APP_CALL_RATE } from "../apps/call-deps.js";
/** 64 KiB of arguments plus the JSON envelope (review MEDIUM-1). */
export const APP_CALL_BODY_MAX = 96 * 1024;

const principal = (c: Context<{ Variables: TeamVariables }>): BrowserPrincipal => ({
  kind: "browser",
  userId: c.get("user").id,
  teamId: c.get("team").id,
});

export const callSchema = z.strictObject({
  tool: z.string().min(1).max(128),
  arguments: z.unknown().optional(),
  thread_id: uuidSchema.optional(),
});

export const linkSchema = z.strictObject({
  url: z.string().min(1).max(LINK_URL_MAX),
  confirmed: z.boolean().optional(),
  opened: z.boolean().optional(),
});

/** Strict: the team the page believes is active, and the template bytes it was given. */
export const frameQuerySchema = z.strictObject({
  team: uuidSchema,
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

const NOT_FOUND = { code: "app_not_available", message: "This app is not available to you." };

export function teamAppsRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  const callDeps = appCallDepsFor(deps);
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.chat"));
  app.use(async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
  });

  // The rail's Apps section (KOBE-440): the member's apps, and the ones a key of their own adds.
  app.get("/", async (c) => {
    const teamId = c.get("team").id;
    const userId = c.get("user").id;
    const apps = await memberApps(db, teamId, userId);
    // KOBE-1134: each app's icon from its connector's Icon URL, under the logo rules.
    const icons = await deps.appIcons.iconsFor(
      apps.flatMap((a) => (a.connector.iconUrl === null ? [] : [a.connector.iconUrl])),
    );
    return c.json({
      apps: apps.map((a) => ({
        ...viewOf(a),
        icon: a.connector.iconUrl === null ? null : (icons.get(a.connector.iconUrl) ?? null),
      })),
      needsKey: await missingKeyApps(db, teamId, userId),
    });
  });

  app.get("/:appId/template", async (c) => {
    c.header("Content-Security-Policy", "default-src 'none'");
    const appId = c.req.param("appId");
    const found = APP_ID_PATTERN.test(appId)
      ? await memberApp(db, c.get("team").id, c.get("user").id, appId)
      : undefined;
    const html = found ? await memberAppHtml(db, found) : undefined;
    if (!found || html === undefined) return c.json(NOT_FOUND, 404);
    return c.json({
      html,
      sha256: found.sha256,
      connectorId: found.connector.id,
      uri: found.uri,
    });
  });

  app.get("/:appId/frame", async (c) => {
    if (!mayLoadAppFrame(c.req.raw.headers, deps.publicUrl)) {
      return c.json(
        { code: "forbidden_origin", message: "Only Kaiju's own frames load this." },
        403,
      );
    }
    const query = frameQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!query.success) {
      return invalidRequest(c, "Send team and sha256.");
    }
    const teamId = c.get("team").id;
    if (query.data.team !== teamId) {
      return c.json(
        {
          code: "team_mismatch",
          message: "Your active team changed in another tab. Reload to continue.",
          activeTeamId: teamId,
        },
        409,
      );
    }
    const appId = c.req.param("appId");
    const found = APP_ID_PATTERN.test(appId)
      ? await memberApp(db, teamId, c.get("user").id, appId)
      : undefined;
    const html = found ? await memberAppHtml(db, found) : undefined;
    if (!found || html === undefined) return c.json(NOT_FOUND, 404);
    const document = appFrameDocument(html, query.data.sha256);
    if (document === "stale") {
      return c.json({ code: "stale", message: "This app changed. Reload to see it." }, 409);
    }
    return document;
  });

  app.get("/:appId/tools", async (c) => {
    const appId = c.req.param("appId");
    if (!APP_ID_PATTERN.test(appId)) return c.json(NOT_FOUND, 404);
    // Same per-member budget as calls (review LOW-8).
    const limited = await takeRateToken(callDeps, principal(c), appId);
    if (limited && !limited.ok) {
      return c.json({ error: { code: limited.code, message: limited.message } }, limited.status);
    }
    const found = APP_ID_PATTERN.test(appId)
      ? await memberApp(db, c.get("team").id, c.get("user").id, appId)
      : undefined;
    if (!found) return c.json(NOT_FOUND, 404);
    // A write tool only when a team admin granted it to this app (KOBE-642).
    const granted = found.connector.tools.some(needsAppGrant)
      ? await appGrants(db, c.get("team").id, found.connector.id, found.uri, found.connector.tools)
      : new Map<string, string>();
    const tools = found.connector.tools
      .filter((tool) => checkAppTool(found.connector, tool.name).ok)
      .filter((tool) => !needsAppGrant(tool) || granted.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        ...(tool.title === undefined ? {} : { title: tool.title }),
        description: tool.description,
        inputSchema: tool.input_schema,
        ...(tool.output_schema === undefined ? {} : { outputSchema: tool.output_schema }),
        annotations: tool.annotations,
      }));
    return c.json({ tools });
  });

  // Review MEDIUM-1: the rate-limit token is taken before the body is read, and the body is
  // capped (64 KiB of arguments plus the envelope).
  app.post("/:appId/calls", async (c, next) => {
    const appId = c.req.param("appId");
    if (!APP_ID_PATTERN.test(appId)) return c.json({ error: NOT_FOUND }, 404);
    const limited = await takeRateToken(callDeps, principal(c), appId);
    if (limited && !limited.ok) {
      return c.json({ error: { code: limited.code, message: limited.message } }, limited.status);
    }
    await next();
  });
  app.post(
    "/:appId/calls",
    bodyLimit({
      maxSize: APP_CALL_BODY_MAX,
      onError: (c) =>
        c.json({ error: { code: "too_large", message: "The call is too large." } }, 413),
    }),
  );
  app.post("/:appId/calls", async (c) => {
    const appId = c.req.param("appId");
    const body = await parseBody(c, callSchema);
    if (!body) {
      return c.json(
        { error: { code: "invalid_request", message: "Send {tool, arguments, thread_id?}." } },
        400,
      );
    }
    const outcome = await callApp(callDeps, principal(c), appId, {
      tool: body.tool,
      arguments: body.arguments,
      threadId: body.thread_id,
    });
    if (outcome.ok) return c.json({ result: outcome.result });
    return c.json({ error: { code: outcome.code, message: outcome.message } }, outcome.status);
  });

  // KOBE-656: an app's link, under the calls' rate limit; the browser opens the tab.
  app.post("/:appId/links", async (c) => {
    const appId = c.req.param("appId");
    if (!APP_ID_PATTERN.test(appId)) return c.json({ error: NOT_FOUND }, 404);
    const limited = await takeRateToken(callDeps, principal(c), appId);
    if (limited && !limited.ok) {
      return c.json({ error: { code: limited.code, message: limited.message } }, limited.status);
    }
    const body = await parseBody(c, linkSchema);
    if (!body) {
      return c.json(
        { error: { code: "invalid_request", message: "Send {url, confirmed?}." } },
        400,
      );
    }
    const outcome = await openAppLink(callDeps, principal(c), appId, {
      url: body.url,
      confirmed: body.confirmed === true,
      opened: body.opened === true,
    });
    if (outcome.ok) return c.json({ decision: outcome.decision, host: outcome.host });
    return c.json({ error: { code: outcome.code, message: outcome.message } }, outcome.status);
  });

  return app;
}
