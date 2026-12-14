import type { Context } from "hono";
import { z } from "zod";
import {
  auditQuerySchema,
  type AuditEntry,
  type AuditPage,
  type AuditQuery,
  readBuiltinRenames,
  type KaijuDb,
  type TeamAuditEntry,
  type TeamAuditPage,
} from "@kaiju/db";
import { withViaAgent } from "./via-agent.js";

type Parsed = { ok: true; value: AuditQuery } | { ok: false; response: Response };

/** Validates audit list query parameters (strict: unknown parameters are a 400). */
export function parseAuditQuery(c: Context, { allowTeamFilter = true } = {}): Parsed {
  const raw = c.req.query();
  const parsed = auditQuerySchema.safeParse(raw);
  if (!parsed.success || (!allowTeamFilter && raw.teamId !== undefined)) {
    return {
      ok: false,
      response: c.json(
        {
          code: "invalid_request",
          message:
            "Check the filters: limit 1-200, before/after (not both), a known action or category, " +
            "actorId (and teamId on the site log) as ids, since/until as ISO date-times, " +
            "q of 1-200 characters without control characters.",
        },
        400,
      ),
    };
  }
  return { ok: true, value: parsed.data };
}

/** The `:id` of an event permalink (KOBE-972): a uuid, else a 400. */
export function parseEventId(
  c: Context,
): { ok: true; value: string } | { ok: false; response: Response } {
  const id = z.uuid().safeParse(c.req.param("id"));
  if (id.success) return { ok: true, value: id.data.toLowerCase() };
  return {
    ok: false,
    response: c.json({ code: "invalid_request", message: "An event id is a uuid." }, 400),
  };
}

/** JSON body of one page; `nextCursor` is a string so clients treat it as opaque. */
export function auditPageBody(page: AuditPage | TeamAuditPage) {
  return {
    events: page.events.map((e) => ({ ...e, at: e.at.toISOString() })),
    nextCursor: page.nextCursor === null ? null : String(page.nextCursor),
  };
}

/**
 * {@link auditPageBody} with "via agent" views for `userId` (KOBE-623): events a person caused
 * through a Kaiju MCP admin tool name the thread, run and tool call, and whether the viewer may
 * open that thread.
 */
export async function auditPageBodyFor(
  db: KaijuDb,
  userId: string,
  page: AuditPage | TeamAuditPage,
) {
  const body = auditPageBody(page);
  // KOBE-826: rows keep the built-in tools' names from before the rename (append-only); the view
  // explains them from the segments migration 0260 recorded (`{}` when it renamed nothing).
  const { segments } = await readBuiltinRenames(db);
  return {
    ...body,
    events: await withViaAgent(db, userId, body.events),
    renamedToolSegments: segments,
  };
}

/**
 * One event (a permalink, KOBE-972) as {@link auditPageBodyFor} shows it in a page:
 * `{ event, renamedToolSegments }`.
 */
export async function auditEventBodyFor(
  db: KaijuDb,
  userId: string,
  event: AuditEntry | TeamAuditEntry,
) {
  const one = { events: [event], nextCursor: null } as AuditPage | TeamAuditPage;
  const { events, renamedToolSegments } = await auditPageBodyFor(db, userId, one);
  return { event: events[0], renamedToolSegments };
}
