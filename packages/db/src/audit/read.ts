import { and, asc, desc, eq, gt, gte, inArray, lt, lte, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { KaijuDb, KaijuTx } from "../client.js";
import { auditLog, type AuditActorKind } from "../schema/audit.js";
import { users } from "../schema/auth.js";
import {
  auditActionNames,
  auditCategoryNames,
  currentAuditAction,
  currentAuditCategory,
  type AuditAction,
} from "./events.js";

export const AUDIT_PAGE_DEFAULT = 50;
export const AUDIT_PAGE_MAX = 200;

/** A current or historical (pre-KOBE-255 `install.*`) action name, read as the current one. */
const actionFilter = z.string().transform((value, ctx): AuditAction => {
  const action = currentAuditAction(value);
  if (action === null) {
    ctx.addIssue({ code: "custom", message: "unknown action" });
    return z.NEVER;
  }
  return action;
});

/** A current or historical (`install`) category, read as the current one (`site`). */
const categoryFilter = z.string().transform((value, ctx): string => {
  const category = currentAuditCategory(value);
  if (category === null) {
    ctx.addIssue({ code: "custom", message: "unknown category" });
    return z.NEVER;
  }
  return category;
});

/** Longest free-text search (KOBE-972). */
export const AUDIT_SEARCH_MAX = 200;

/** Shortest search: the trigram index (`audit_log_search_trgm_idx`) needs three characters. */
export const AUDIT_SEARCH_MIN = 3;

/** Free text for `q`: trimmed, 3-200 characters, no control characters. */
export const auditSearchText = z
  .string()
  .trim()
  .min(AUDIT_SEARCH_MIN)
  .max(AUDIT_SEARCH_MAX)
  .refine((text) => ![...text].some((ch) => ch.charCodeAt(0) < 0x20 || ch === "\u007f"), {
    message: "no control characters",
  });

/**
 * Filters and keyset cursor for reading the audit log. Newest first by default (`before` pages
 * backwards); with `after`, oldest first (export-style, pages forwards). Cursors are `seq` values.
 * An action or category filter also matches rows stored under its historical names (KOBE-255).
 */
export const auditQuerySchema = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(AUDIT_PAGE_MAX).optional(),
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().nonnegative().optional(),
    action: actionFilter.optional(),
    category: categoryFilter.optional(),
    actorId: z.uuid().optional(),
    teamId: z.uuid().optional(),
    since: z.iso.datetime({ offset: true }).optional(),
    until: z.iso.datetime({ offset: true }).optional(),
    /** Free text matched (case-insensitively) against the action and the target's values. */
    q: auditSearchText.optional(),
  })
  .refine((q) => q.before === undefined || q.after === undefined, {
    message: "use either before or after",
  });

export type AuditQuery = z.output<typeof auditQuerySchema>;

export interface AuditEntry {
  readonly id: string;
  readonly seq: number;
  readonly at: Date;
  readonly teamId: string | null;
  readonly actor: {
    readonly kind: AuditActorKind;
    readonly id: string | null;
    /** Current name and email of a user actor (users are never deleted), else null. */
    readonly name: string | null;
    readonly email: string | null;
  };
  readonly action: string;
  readonly target: Record<string, unknown>;
  readonly ip: string | null;
  readonly userAgent: string | null;
  readonly prevHash: string;
  readonly hash: string;
}

export interface AuditPage {
  readonly events: AuditEntry[];
  /** Pass as `before` (or `after` when paging forwards) for the next page; null at the end. */
  readonly nextCursor: number | null;
}

/**
 * What a Site search may match in a Workspace event (KOBE-972): the Site audit view's allow-list
 * (`services/server/src/audit/site-view.ts`), so a search never finds an event by a value the
 * Site view hides (a thread id, a folder name). Site-level events (`team_id` null) match on every
 * key, as they are shown whole.
 */
export interface AuditSearchWall {
  readonly visibleKeys: Iterable<string>;
  /** Keys still hidden for one action although allowed elsewhere. */
  readonly hiddenByAction: Readonly<Record<string, readonly string[]>>;
}

/** `q` as an ILIKE operand: `%`, `_` and the escape character match themselves. */
const likeEscape = (text: string) => text.replace(/[\\%_]/g, "\\$&");

/**
 * Free-text search over the action and the target's top-level values (KOBE-972). The first
 * clause is the trigram index's condition (`audit_log_search_trgm_idx`, migration 0294): the
 * text as it appears in `target::text` (JSON-escaped: `q` holds no control characters, so only
 * `"` and `\` differ). It finds a superset; the second clause keeps the events whose action or one
 * of whose values (on a key the wall shows, when there is one) contains the text.
 */
function searchCondition(q: string, wall: AuditSearchWall | undefined): SQL {
  const pattern = `%${likeEscape(q)}%`;
  const encoded = `%${likeEscape(JSON.stringify(q).slice(1, -1))}%`;
  const keyShown =
    wall === undefined
      ? sql`true`
      : sql`(${auditLog.teamId} IS NULL OR (kv.key = ANY(${sql.param([...wall.visibleKeys])}::text[])
          AND (${auditLog.action} || ':' || kv.key) <> ALL(${sql.param(
            Object.entries(wall.hiddenByAction).flatMap(([action, keys]) =>
              keys.map((key) => `${action}:${key}`),
            ),
          )}::text[])))`;
  return sql`((${auditLog.action} || ' ') || (${auditLog.target})::text) ILIKE ${encoded}
    AND (${auditLog.action} ILIKE ${pattern}
      OR EXISTS (SELECT 1 FROM jsonb_each_text(${auditLog.target}) AS kv
                 WHERE kv.value ILIKE ${pattern} AND ${keyShown}))`;
}

function conditions(query: AuditQuery, wall?: AuditSearchWall): SQL[] {
  const where: (SQL | undefined)[] = [
    query.before === undefined ? undefined : lt(auditLog.seq, query.before),
    query.after === undefined ? undefined : gt(auditLog.seq, query.after),
    query.action === undefined
      ? undefined
      : inArray(auditLog.action, auditActionNames(query.action)),
    // Stored first segment of the action: uses audit_log_category_seq_idx.
    query.category === undefined
      ? undefined
      : inArray(auditLog.category, auditCategoryNames(query.category)),
    query.actorId === undefined ? undefined : eq(auditLog.actorId, query.actorId),
    query.teamId === undefined ? undefined : eq(auditLog.teamId, query.teamId),
    query.since === undefined ? undefined : gte(auditLog.at, new Date(query.since)),
    query.until === undefined ? undefined : lte(auditLog.at, new Date(query.until)),
    query.q === undefined ? undefined : searchCondition(query.q, wall),
  ];
  return where.filter((c): c is SQL => c !== undefined);
}

/** Session-bound team of the current transaction (withTeam), or NULL outside one. */
const ACTIVE_TEAM = sql`NULLIF(current_setting('kobe.team_id', true), '')::uuid`;

async function select(
  executor: KaijuDb | KaijuTx,
  query: AuditQuery,
  where: SQL[],
): Promise<{ rows: AuditEntry[]; nextCursor: number | null }> {
  const limit = query.limit ?? AUDIT_PAGE_DEFAULT;
  const forwards = query.after !== undefined;
  const rows = await executor
    .select({
      id: auditLog.id,
      seq: auditLog.seq,
      at: auditLog.at,
      teamId: auditLog.teamId,
      actorKind: auditLog.actorKind,
      actorId: auditLog.actorId,
      actorName: users.name,
      actorEmail: users.email,
      action: auditLog.action,
      target: auditLog.target,
      ip: sql<string | null>`host(${auditLog.ip})`,
      userAgent: auditLog.userAgent,
      prevHash: auditLog.prevHash,
      hash: auditLog.hash,
    })
    .from(auditLog)
    .leftJoin(users, and(eq(users.id, auditLog.actorId), eq(auditLog.actorKind, "user")))
    .where(and(...where))
    .orderBy(forwards ? asc(auditLog.seq) : desc(auditLog.seq))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map((r) => ({
      id: r.id,
      seq: r.seq,
      at: r.at,
      teamId: r.teamId,
      actor: { kind: r.actorKind, id: r.actorId, name: r.actorName, email: r.actorEmail },
      action: r.action,
      target: r.target,
      ip: r.ip,
      userAgent: r.userAgent,
      prevHash: r.prevHash,
      hash: r.hash,
    })),
    nextCursor: rows.length > limit && last ? last.seq : null,
  };
}

/**
 * Reads the site-wide audit log (site Owner/Admin, spec D6). Validate untrusted input with
 * `auditQuerySchema` first. Keyset pagination over `seq`: stable under concurrent appends.
 */
export async function listAuditEvents(
  db: KaijuDb,
  query: AuditQuery,
  options: { readonly searchWall?: AuditSearchWall } = {},
): Promise<AuditPage> {
  // A search of the Site log must say what the Site may match (fail closed, KOBE-972).
  if (query.q !== undefined && options.searchWall === undefined) {
    throw new Error("listAuditEvents: a search (q) needs the Site view's searchWall");
  }
  const { rows, nextCursor } = await select(db, query, conditions(query, options.searchWall));
  return { events: rows, nextCursor };
}

/** One event of the site-wide log by its id (a permalink, KOBE-972); null when there is none. */
export async function getAuditEvent(db: KaijuDb, id: string): Promise<AuditEntry | null> {
  const { rows } = await select(db, { limit: 1 }, [eq(auditLog.id, id)]);
  return rows[0] ?? null;
}

/** An event as the team view shows it: no client address, user agent or chain fields. */
export type TeamAuditEntry = Omit<AuditEntry, "ip" | "userAgent" | "prevHash" | "hash">;

export interface TeamAuditPage {
  readonly events: TeamAuditEntry[];
  readonly nextCursor: number | null;
}

/**
 * Reads the team audit view (team admins, spec D6) inside a `withTeam()` transaction. The team is
 * not a parameter: the query matches `team_id` against the transaction's `kobe.team_id`, the same
 * setting team RLS uses, so outside withTeam it returns nothing and a `teamId` in the query is
 * ignored. Client IPs, user agents and hash-chain fields stay in the site view.
 */
export async function listTeamAuditEvents(tx: KaijuTx, query: AuditQuery): Promise<TeamAuditPage> {
  const { teamId: _ignored, ...rest } = query;
  const { rows, nextCursor } = await select(tx, rest, [
    sql`${auditLog.teamId} = ${ACTIVE_TEAM}`,
    ...conditions(rest),
  ]);
  return {
    events: rows.map(teamEntry),
    nextCursor,
  };
}

const teamEntry = ({ ip: _ip, userAgent: _ua, prevHash: _p, hash: _h, ...event }: AuditEntry) =>
  event;

/**
 * One event of the team view by its id (a permalink, KOBE-972), inside `withTeam()` like
 * {@link listTeamAuditEvents}: null when it does not exist or belongs to another team (or none).
 */
export async function getTeamAuditEvent(tx: KaijuTx, id: string): Promise<TeamAuditEntry | null> {
  const { rows } = await select(tx, { limit: 1 }, [
    sql`${auditLog.teamId} = ${ACTIVE_TEAM}`,
    eq(auditLog.id, id),
  ]);
  return rows[0] ? teamEntry(rows[0]) : null;
}
