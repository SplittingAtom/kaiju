import { Hono } from "hono";
import { getTeamAuditEvent, listTeamAuditEvents, withTeam } from "@kaiju/db";
import { exportFilters, exportResponse, parseExportQuery } from "../audit/export/http.js";
import { EXPORT_PAGE_SIZE } from "../audit/export/stream.js";
import { hitRateLimit } from "../rate-limit.js";
import {
  auditEventBodyFor,
  auditPageBodyFor,
  parseAuditQuery,
  parseEventId,
  searchRateLimited,
} from "../audit/http.js";
import { requireTeam, requireTeamPermission, type TeamVariables } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";

/**
 * The active team's audit view (spec D6; §6.1 `/v1/team/audit`), team admins only: the events
 * recorded for this team (membership, invitations, team agents, and site-level actions on the
 * team such as break-glass), with the same paging, filters, search (`q`, over the full record) and
 * live-tail cursor (`after`) as the site log except `teamId` (KOBE-972).
 */
export function teamAuditRoutes(deps: ServerDeps): Hono<{ Variables: TeamVariables }> {
  const app = new Hono<{ Variables: TeamVariables }>();
  const db = deps.database.db;
  app.use(requireTeam(deps));
  app.use(requireTeamPermission("team.audit.read"));

  /**
   * CSV or JSONL download of the team view for a date range (KOBE-19), narrowed by the list's
   * filters and search when given (KOBE-972). Every page is read inside `withTeam`, so RLS and
   * the team match apply; the download holds no transaction open.
   */
  app.get("/export", async (c) => {
    const parsed = parseExportQuery(c, { allowTeamFilter: false });
    if (!parsed.ok) return parsed.response;
    const teamId = c.get("team").id;
    const actorId = c.get("user").id;
    const allowed = await hitRateLimit(db, `audit-export:${actorId}`, {
      windowMs: 60_000,
      max: 6,
    });
    if (!allowed) {
      return c.json({ code: "rate_limited", message: "Try the export again in a minute." }, 429);
    }
    const filters = exportFilters(parsed.value);
    return exportResponse(c, {
      db,
      query: parsed.value,
      scope: "team",
      actorId,
      teamId,
      fetchPage: (after) =>
        withTeam(db, teamId, (tx) =>
          listTeamAuditEvents(tx, { ...filters, after, limit: EXPORT_PAGE_SIZE }),
        ),
    });
  });

  app.get("/", async (c) => {
    const query = parseAuditQuery(c, { allowTeamFilter: false });
    if (!query.ok) return query.response;
    const limited = await searchRateLimited(c, db, query.value, c.get("user").id);
    if (limited) return limited;
    // The team comes from the withTeam transaction (kobe.team_id), not from a parameter.
    const teamId = c.get("team").id;
    const page = await withTeam(db, teamId, (tx) => listTeamAuditEvents(tx, query.value));
    return c.json(await auditPageBodyFor(db, c.get("user").id, page));
  });

  /** One of this team's events by its id (a viewer permalink, KOBE-972); 404 for any other. */
  app.get("/events/:id", async (c) => {
    const id = parseEventId(c);
    if (!id.ok) return id.response;
    const teamId = c.get("team").id;
    const event = await withTeam(db, teamId, (tx) => getTeamAuditEvent(tx, id.value));
    if (event === null) return c.json({ code: "not_found", message: "No such event." }, 404);
    return c.json(await auditEventBodyFor(db, c.get("user").id, event));
  });

  return app;
}
