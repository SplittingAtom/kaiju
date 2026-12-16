import { Hono, type Context } from "hono";
import { ttlCache } from "../admin-attention/cache.js";
import { siteSummary, siteTilesFor } from "../admin-summary/site.js";
import { anyTeamTile, teamSummary } from "../admin-summary/team.js";
import type { Tile } from "../admin-summary/tiles.js";
import {
  canonicalTimeZone,
  DEFAULT_TREND_RANGE,
  DEFAULT_TREND_TIME_ZONE,
  pgKnowsTimeZone,
  resolveTrendTimeZone,
  TREND_RANGES,
  trendWindow,
  type TrendRange,
  type TrendWindow,
} from "../admin-summary/trends.js";
import type { AuthVariables } from "../auth/session.js";
import { requireTeam, type TeamVariables } from "../authz/middleware.js";
import { teamPermissionsFor, type TeamPermission } from "../authz/permissions.js";
import type { ServerDeps } from "../deps.js";
import { logger } from "../logger.js";
import { isWorkspaceSteward } from "../memory/stewards.js";
import { hitRateLimit } from "../rate-limit.js";

const log = logger.child({ component: "admin-summary" });

/**
 * The console homes' summary tiles (KOBE-852, AO-3). `GET /v1/team/summary`: the Workspace's runs,
 * failures, usage against budget, approvals, provider errors and top skills over 24 h and 7 d,
 * the tiles the caller's role may open. `GET /v1/site/summary`: the same summed over every
 * Workspace, the top five Workspaces by spend and by failure rate, and the system health summary.
 * Each numeric tile also has its daily series (KOBE-978, `?days=7|30&tz=<IANA>`). Aggregates only,
 * cached for a minute (the page polls every 60 s while visible) and limited per
 * user.
 */

/** Answers stay this long: the figures cover hours and days. */
export const SUMMARY_CACHE_MS = 60_000;
/** Three open console homes polling every minute fit, with focus reloads. */
export const SUMMARY_RATE_LIMIT = { windowMs: 60_000, max: 20 };
/**
 * Answers computed for a user rather than read from the cache (KOBE-978): each range and time
 * zone is its own answer, and on the Site one is a scan of every Workspace, so trying many zones
 * must not turn the cache off. A console home needs one a minute, plus a range switch or two.
 */
export const SUMMARY_MISS_LIMIT = { windowMs: 60_000, max: 6 };

const FORBIDDEN = { code: "forbidden", message: "You don't have permission to do that." } as const;
const RATE_LIMITED = {
  code: "rate_limited",
  message: "Too many refreshes. The summary will try again shortly.",
} as const;

const INVALID_RANGE = {
  code: "invalid_request",
  message: "Send days as 7 or 30 and tz as an IANA time zone.",
} as const;

/**
 * The sparklines' range (`days`, 7 or 30; default 7) and the viewer's time zone (`tz`, an IANA
 * name; default UTC), KOBE-978. Null when either is not valid. A zone the database lacks is
 * answered in UTC, with `range.timeZoneFallback` true (KOBE-1009).
 */
export function trendParams(c: Context): { days: TrendRange; timeZone: string } | null {
  const rawDays = c.req.query("days");
  const rawTz = c.req.query("tz");
  const days =
    rawDays === undefined ? DEFAULT_TREND_RANGE : TREND_RANGES.find((r) => String(r) === rawDays);
  const timeZone = rawTz === undefined ? DEFAULT_TREND_TIME_ZONE : canonicalTimeZone(rawTz);
  if (days === undefined || timeZone === null) return null;
  return { days, timeZone };
}

const logFailure = (kind: string, err: unknown) => log.warn({ err, kind }, "summary tile failed");

async function overLimit(
  deps: ServerDeps,
  c: Context,
  cached: boolean,
): Promise<Response | undefined> {
  const userId = (c.get("user") as { id: string }).id;
  const db = deps.database.db;
  const allowed =
    (await hitRateLimit(db, `admin-summary:${userId}`, SUMMARY_RATE_LIMIT)) &&
    (cached || (await hitRateLimit(db, `admin-summary-miss:${userId}`, SUMMARY_MISS_LIMIT)));
  if (allowed) return undefined;
  c.header("Retry-After", "30");
  return c.json(RATE_LIMITED, 429);
}

/** The range's zone as the database accepts it, UTC when it does not (KOBE-1009). */
async function resolveRange(deps: ServerDeps, range: { days: TrendRange; timeZone: string }) {
  const zone = await resolveTrendTimeZone(range.timeZone, (tz) =>
    pgKnowsTimeZone(deps.database.db, tz),
  );
  return { days: range.days, ...zone };
}

const body = (tiles: readonly Tile[], now: Date, trend: TrendWindow, fellBack: boolean) => ({
  tiles,
  range: {
    days: trend.days,
    timeZone: trend.timeZone,
    ...(fellBack ? { timeZoneFallback: true } : {}),
  },
  windows: {
    day: new Date(now.getTime() - 86_400_000).toISOString(),
    week: new Date(now.getTime() - 7 * 86_400_000).toISOString(),
  },
  generatedAt: now.toISOString(),
});

type SummaryBody = ReturnType<typeof body>;

export function teamSummaryRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  const cache = ttlCache<SummaryBody>(SUMMARY_CACHE_MS);
  app.use(requireTeam(deps));
  app.get("/", async (c) => {
    const { id: teamId, role } = c.get("team");
    const userId = c.get("user").id;
    const memorySteward = await isWorkspaceSteward(db, teamId, userId);
    const permissions = new Set<TeamPermission>(teamPermissionsFor(role, { memorySteward }));
    if (!anyTeamTile(permissions)) return c.json(FORBIDDEN, 403);
    const asked = trendParams(c);
    if (asked === null) return c.json(INVALID_RANGE, 400);
    const range = await resolveRange(deps, asked);
    // Per team, range, zone and permission set: callers with the same tiles share the answer.
    const key = `team:${teamId}:${range.days}:${range.timeZone}:${[...permissions].sort().join(",")}`;
    const refused = await overLimit(deps, c, cache.has(key));
    if (refused) return refused;
    c.header("cache-control", "private, no-store");
    return c.json(
      await cache.get(key, async () => {
        const now = new Date();
        const trend = trendWindow(now, range.days, range.timeZone);
        const tiles = await teamSummary(db, teamId, permissions, logFailure, trend, now);
        return body(tiles, now, trend, range.fellBack);
      }),
    );
  });
  return app;
}

export function siteSummaryRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  const cache = ttlCache<SummaryBody>(SUMMARY_CACHE_MS);
  app.get("/", async (c) => {
    const kinds = siteTilesFor(c.get("siteRole"));
    if (kinds.length === 0) return c.json(FORBIDDEN, 403);
    const asked = trendParams(c);
    if (asked === null) return c.json(INVALID_RANGE, 400);
    const range = await resolveRange(deps, asked);
    const key = `site:${range.days}:${range.timeZone}:${kinds.join(",")}`;
    const refused = await overLimit(deps, c, cache.has(key));
    if (refused) return refused;
    c.header("cache-control", "private, no-store");
    return c.json(
      await cache.get(key, async () => {
        const now = new Date();
        const trend = trendWindow(now, range.days, range.timeZone);
        const tiles = await siteSummary(db, kinds, { onError: logFailure, trend, now });
        return body(tiles, now, trend, range.fellBack);
      }),
    );
  });
  return app;
}
