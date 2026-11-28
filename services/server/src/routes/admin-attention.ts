import { Hono } from "hono";
import { ttlCache } from "../admin-attention/cache.js";
import type { Tally } from "../admin-attention/queues.js";
import type { AttentionQueue } from "../admin-attention/queues.js";
import { anySiteQueue, siteAttention } from "../admin-attention/site.js";
import { anyTeamQueue, teamAttention } from "../admin-attention/team.js";
import type { AuthVariables } from "../auth/session.js";
import { requireTeam, type TeamVariables } from "../authz/middleware.js";
import { teamPermissionsFor, type TeamPermission } from "../authz/permissions.js";
import type { ServerDeps } from "../deps.js";
import { isWorkspaceSteward } from "../memory/stewards.js";
import { logger } from "../logger.js";
import { grantsOf } from "../skills/registry/grants.js";

const log = logger.child({ component: "admin-attention" });
/** Counts that are the same for every caller (the site egress scan, review L3). */
const SHARED_CACHE_MS = 60_000;

const logFailure = (kind: string, err: unknown) =>
  log.warn({ err, kind }, "attention queue count failed");

const FORBIDDEN = { code: "forbidden", message: "You don't have permission to do that." } as const;

/**
 * `GET /v1/team/attention` (KOBE-850, AO-1): the Workspace console home's "Needs your
 * attention" queues, `{queues: [{kind, category, count, oldestAt, href}]}`. Only queues the
 * caller's role (and Workspace memory steward grant) may act on are listed; a caller who may act
 * on none gets 403. Counts run under the active team's RLS, a failing queue comes back as `{count: null, error:
 * true}` while the rest count, and answers are cached for 15 s per caller.
 */
export function teamAttentionRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  const cache = ttlCache<AttentionQueue[]>();
  app.use(requireTeam(deps));
  app.get("/", async (c) => {
    const { id: teamId, role } = c.get("team");
    const userId = c.get("user").id;
    const memorySteward = await isWorkspaceSteward(db, teamId, userId);
    const permissions = new Set<TeamPermission>(teamPermissionsFor(role, { memorySteward }));
    if (!anyTeamQueue(permissions)) return c.json(FORBIDDEN, 403);
    const key = `team:${teamId}:${userId}:${[...permissions].join(",")}`;
    const queues = await cache.get(key, () => teamAttention(db, teamId, permissions, logFailure));
    return c.json({ queues });
  });
  return app;
}

/**
 * `GET /v1/site/attention` (KOBE-850, AO-1): the Site console home's queues, for Site
 * admins and the Owner, Skill reviewers (the Registry queue) and Site memory stewards (Site
 * proposals); anyone else gets 403. Same shape and caching as the Workspace endpoint.
 */
export function siteAttentionRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  const cache = ttlCache<AttentionQueue[]>();
  const shared = ttlCache<Tally>(SHARED_CACHE_MS);
  app.get("/", async (c) => {
    const userId = c.get("user").id;
    const siteRole = c.get("siteRole");
    const who = { userId, siteRole, grants: await grantsOf(db, userId) };
    if (!anySiteQueue(who)) return c.json(FORBIDDEN, 403);
    const key = `site:${userId}:${siteRole ?? "user"}:${[...who.grants].sort().join(",")}`;
    const queues = await cache.get(key, () =>
      siteAttention(db, who, { onError: logFailure, shared }),
    );
    return c.json({ queues });
  });
  return app;
}
