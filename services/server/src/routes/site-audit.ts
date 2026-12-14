import { Hono } from "hono";
import { getAuditEvent, listAuditEvents, verifyAuditChain } from "@kaiju/db";
import { exportFilters, exportResponse, parseExportQuery } from "../audit/export/http.js";
import { EXPORT_PAGE_SIZE } from "../audit/export/stream.js";
import { readForwardingHealth } from "../audit/forward/state.js";
import {
  auditEventBodyFor,
  auditPageBodyFor,
  parseAuditQuery,
  parseEventId,
  searchRateLimited,
} from "../audit/http.js";
import { SITE_SEARCH_WALL, siteViewEvent } from "../audit/site-view.js";
import type { AuthVariables } from "../auth/session.js";
import { requireSitePermission } from "../authz/middleware.js";
import type { ServerDeps } from "../deps.js";
import { hitRateLimit } from "../rate-limit.js";

/** Exports one admin may start per minute (each streams the log). */
export const AUDIT_EXPORTS_PER_MINUTE = 6;

/** Full-chain checks one admin may start per minute (each reads the whole table). */
export const INTEGRITY_CHECKS_PER_MINUTE = 3;

export { AUDIT_SEARCHES_PER_MINUTE } from "../audit/http.js";

/**
 * The site-wide audit log (spec D6, D8; §6.1 `/v1/site/audit`), site Owner/Admin only:
 * every event, newest first, keyset-paginated (`before`/`after` = seq) and filterable by action,
 * category, actor, team and time. `GET /integrity` recomputes the hash chain.
 *
 * The list and the export are inside the Site wall (KOBE-666, SM20): a Workspace's events show
 * only allow-listed metadata, never thread, entry, run, pass or candidate ids
 * (`audit/site-view.ts`); the Workspace's own log keeps them. The free-text search (`q`,
 * KOBE-972) matches only what that view shows (`SITE_SEARCH_WALL`), and `after` is the viewer's
 * live tail: events newer than the newest one shown, oldest first.
 */
export function siteAuditRoutes(deps: ServerDeps): Hono<{ Variables: AuthVariables }> {
  const app = new Hono<{ Variables: AuthVariables }>();
  const db = deps.database.db;
  app.use(requireSitePermission("site.audit.read"));

  app.get("/", async (c) => {
    const query = parseAuditQuery(c);
    if (!query.ok) return query.response;
    const limited = await searchRateLimited(c, db, query.value, c.get("user").id);
    if (limited) return limited;
    const page = await listAuditEvents(db, query.value, { searchWall: SITE_SEARCH_WALL });
    const shown = { ...page, events: page.events.map(siteViewEvent) };
    return c.json(await auditPageBodyFor(db, c.get("user").id, shown));
  });

  /** One event by its id, in the Site view (a viewer permalink, KOBE-972). */
  app.get("/events/:id", async (c) => {
    const id = parseEventId(c);
    if (!id.ok) return id.response;
    const event = await getAuditEvent(db, id.value);
    if (event === null) return c.json({ code: "not_found", message: "No such event." }, 404);
    return c.json(await auditEventBodyFor(db, c.get("user").id, siteViewEvent(event)));
  });

  /**
   * CSV or JSONL download of the log for a date range (KOBE-19), narrowed by the list's filters
   * and search when given (KOBE-972: the viewer exports the view it shows).
   */
  app.get("/export", async (c) => {
    const parsed = parseExportQuery(c);
    if (!parsed.ok) return parsed.response;
    const actorId = c.get("user").id;
    const allowed = await hitRateLimit(db, `audit-export:${actorId}`, {
      windowMs: 60_000,
      max: AUDIT_EXPORTS_PER_MINUTE,
    });
    if (!allowed) {
      return c.json({ code: "rate_limited", message: "Try the export again in a minute." }, 429);
    }
    const filters = exportFilters(parsed.value);
    return exportResponse(c, {
      db,
      query: parsed.value,
      scope: "site",
      actorId,
      fetchPage: async (after) => {
        const page = await listAuditEvents(
          db,
          { ...filters, after, limit: EXPORT_PAGE_SIZE },
          { searchWall: SITE_SEARCH_WALL },
        );
        return { ...page, events: page.events.map(siteViewEvent) };
      },
    });
  });

  /** Forwarding health (syslog, OTLP): cursor, lag, failures and the next retry (KOBE-19). */
  app.get("/forwarding", async (c) =>
    c.json(
      await readForwardingHealth(db, deps.auditForwardingDestinations, deps.auditForwardingSecrets),
    ),
  );

  /** Recomputes the whole chain; `head` is the value to anchor outside the database. */
  app.get("/integrity", async (c) => {
    const allowed = await hitRateLimit(db, `audit-integrity:${c.get("user").id}`, {
      windowMs: 60_000,
      max: INTEGRITY_CHECKS_PER_MINUTE,
    });
    if (!allowed) {
      return c.json({ code: "rate_limited", message: "Try the check again in a minute." }, 429);
    }
    const report = await verifyAuditChain(db);
    // The head attested with a key outside the database: record it off the box (KOBE-19).
    const anchor = report.head ? deps.auditAnchor.attest(report.head.seq, report.head.hash) : null;
    return c.json({ ...report, anchor });
  });

  return app;
}
