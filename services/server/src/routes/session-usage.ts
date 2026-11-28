import { Hono, type Context } from "hono";
import type { AuthVariables } from "../auth/session.js";
import {
  requireSitePermission,
  requireTeam,
  requireTeamPermission,
  type TeamVariables,
} from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { hitRateLimit } from "../rate-limit.js";
import { UNCONFIGURED_METRICS } from "../session-usage/metrics.js";
import {
  siteSessionReport,
  teamSessionReport,
  type SessionUsageSource,
} from "../session-usage/report.js";

/**
 * Active sessions on the console homes (KOBE-851). `GET /v1/team/sessions`: the Workspace's awake
 * sandboxes and active runs with CPU and memory (Team admins). `GET /v1/site/sessions`: totals per
 * Workspace and the nodes' CPU and memory (Site Admins). Both are polled every 20 s while the page
 * is visible: limited per user, and the metrics behind them are cached for 15 s.
 */

/** Three open consoles polling every 20 s fit; a runaway client does not. */
export const SESSION_USAGE_RATE_LIMIT = { windowMs: 60_000, max: 20 };

const RATE_LIMITED = {
  code: "rate_limited",
  message: "Too many refreshes. The sessions view will try again shortly.",
} as const;

const UNCONFIGURED: SessionUsageSource = { metrics: UNCONFIGURED_METRICS };

/** The 429 answer when the user is over the limit, else undefined. */
async function overLimit(deps: ServerDeps, c: Context): Promise<Response | undefined> {
  const userId = (c.get("user") as { id: string }).id;
  const key = `session-usage:${userId}`;
  if (await hitRateLimit(deps.database.db, key, SESSION_USAGE_RATE_LIMIT)) return undefined;
  c.header("Retry-After", "30");
  return c.json(RATE_LIMITED, 429);
}

export function teamSessionRoutes(
  deps: ServerDeps,
  source: SessionUsageSource = UNCONFIGURED,
): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.members.manage"));
  app.get("/", async (c) => {
    const refused = await overLimit(deps, c);
    if (refused) return refused;
    c.header("cache-control", "private, no-store");
    return c.json(await teamSessionReport(deps.database.db, source, c.get("team")));
  });
  return app;
}

export function siteSessionRoutes(
  deps: ServerDeps,
  source: SessionUsageSource = UNCONFIGURED,
): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  app.use(requireSitePermission("site.usage.read"));
  app.get("/", async (c) => {
    const refused = await overLimit(deps, c);
    if (refused) return refused;
    c.header("cache-control", "private, no-store");
    return c.json(await siteSessionReport(deps.database.db, source));
  });
  return app;
}
