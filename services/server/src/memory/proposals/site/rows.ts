import { makeCursorCodec, sql, type KaijuTx, type SiteMemoryProposalState } from "@kaiju/db";
import type { SemanticMemoryKind } from "@kaiju/protocol";
import { z } from "zod";
import { MemoryItemError, inactive, invalid } from "../../items/errors.js";

/**
 * Site proposals as stored (`site_memory_proposals`, KOBE-402; KOBE-403, SM19/SM20). The table is
 * site-wide (no RLS), so every read here names what the caller may see: a Workspace's rows by
 * `from_team_id`, the Site's by a Team admin's confirmation (`team_confirmed_by IS NOT NULL`).
 * Role checks are the callers' (`access.ts`); unseen rows answer 404 like missing ones.
 */

export interface Person {
  readonly id: string;
  readonly name: string;
}

export interface SiteProposalRow {
  readonly id: string;
  readonly fromTeamId: string;
  readonly fromTeamName: string;
  readonly statement: string;
  readonly kind: SemanticMemoryKind;
  readonly justification: string;
  readonly endorsed: boolean;
  readonly state: SiteMemoryProposalState;
  /** Open past its expiry: treated as expired (the sweep that marks it is KOBE-653). */
  readonly lapsed: boolean;
  readonly rounds: number;
  readonly proposer: Person;
  readonly confirmedBy: Person | null;
  readonly confirmedAt: string | null;
  /**
   * Every Team admin who confirmed it, in any round (KOBE-666): `team_confirmed_by` keeps only the
   * last, so earlier rounds come from the Workspace's `memory.site_proposal.confirmed` audit events.
   */
  readonly confirmerIds: readonly string[];
  readonly decidedBy: Person | null;
  readonly decidedAt: string | null;
  readonly reason: string | null;
  readonly mergedInto: string | null;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

type Raw = {
  id: string;
  from_team_id: string;
  team_name: string;
  statement: string;
  kind: SemanticMemoryKind;
  justification: string;
  endorsed: boolean;
  state: SiteMemoryProposalState;
  lapsed: boolean;
  rounds: number;
  proposer_id: string;
  proposer_name: string | null;
  team_confirmed_by: string | null;
  confirmer_name: string | null;
  team_confirmed_at: string | Date | null;
  confirmer_ids: string[] | null;
  decided_by: string | null;
  decider_name: string | null;
  decided_at: string | Date | null;
  reason: string | null;
  merged_into: string | null;
  expires_at: string | Date;
  created_at: string | Date;
  updated_at: string | Date;
};

const iso = (v: string | Date) => new Date(v).toISOString();
const isoOrNull = (v: string | Date | null) => (v === null ? null : iso(v));
const person = (id: string | null, name: string | null): Person | null =>
  id === null ? null : { id, name: name ?? "A member" };

function toRow(r: Raw): SiteProposalRow {
  return {
    id: r.id,
    fromTeamId: r.from_team_id,
    fromTeamName: r.team_name,
    statement: r.statement,
    kind: r.kind,
    justification: r.justification,
    endorsed: r.endorsed,
    state: r.state,
    lapsed: r.lapsed,
    rounds: r.rounds,
    proposer: person(r.proposer_id, r.proposer_name) as Person,
    confirmedBy: person(r.team_confirmed_by, r.confirmer_name),
    confirmedAt: isoOrNull(r.team_confirmed_at),
    confirmerIds: r.confirmer_ids ?? [],
    decidedBy: person(r.decided_by, r.decider_name),
    decidedAt: isoOrNull(r.decided_at),
    reason: r.reason,
    mergedInto: r.merged_into,
    expiresAt: iso(r.expires_at),
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}

/** States a proposal can still be acted on in (`changes_requested` is unused: see the ledger). */
export const OPEN_STATES: readonly SiteMemoryProposalState[] = ["awaiting_team", "awaiting_site"];

const COLUMNS = sql`
  SELECT p.id, p.from_team_id, t.name AS team_name, p.statement, p.kind, p.justification,
         p.endorsed, p.state,
         (p.state IN ('awaiting_team', 'awaiting_site', 'changes_requested')
           AND p.expires_at <= now()) AS lapsed,
         p.rounds, p.proposer_id, pu.name AS proposer_name, p.team_confirmed_by,
         cu.name AS confirmer_name, p.team_confirmed_at,
         ARRAY(SELECT p.team_confirmed_by::text WHERE p.team_confirmed_by IS NOT NULL
               UNION
               SELECT a.actor_id::text FROM audit_log a
                WHERE a.action = 'memory.site_proposal.confirmed' AND a.team_id = p.from_team_id
                  AND a.target ->> 'proposalId' = p.id::text AND a.actor_id IS NOT NULL)
           AS confirmer_ids,
         p.decided_by, du.name AS decider_name,
         p.decided_at, p.reason, p.merged_into, p.expires_at, p.created_at, p.updated_at`;
const FROM = sql`
    FROM site_memory_proposals p
    -- team-walker-ok: the proposing Workspace's name, for display (DW-9 settles proposals)
    JOIN teams t ON t.id = p.from_team_id
    JOIN users pu ON pu.id = p.proposer_id
    LEFT JOIN users cu ON cu.id = p.team_confirmed_by
    LEFT JOIN users du ON du.id = p.decided_by`;
const SELECT = sql`${COLUMNS} ${FROM}`;

/** What a caller may see: one Workspace's proposals, or the Site's (confirmed by a Team admin). */
export type Audience =
  { readonly side: "workspace"; readonly teamId: string } | { readonly side: "site" };

const visible = (a: Audience) =>
  a.side === "workspace" ? sql`p.from_team_id = ${a.teamId}` : sql`p.team_confirmed_by IS NOT NULL`;

export const siteProposalNotFound = () =>
  new MemoryItemError("memory_item_not_found", "No such Site proposal.");

/** One proposal the audience may see, or 404. */
export async function readSiteProposal(
  tx: KaijuTx,
  audience: Audience,
  id: string,
  lock = false,
): Promise<SiteProposalRow> {
  const { rows } = await tx.execute<Raw>(sql`${SELECT}
    WHERE p.id = ${id} AND ${visible(audience)} ${lock ? sql`FOR UPDATE OF p` : sql``}`);
  const raw = rows[0];
  if (!raw) throw siteProposalNotFound();
  return toRow(raw);
}

/** Row-locks an open, unexpired proposal in `want` (default: any open state) for an action. */
export async function lockOpen(
  tx: KaijuTx,
  audience: Audience,
  id: string,
  want: readonly SiteMemoryProposalState[] = OPEN_STATES,
): Promise<SiteProposalRow> {
  const row = await readSiteProposal(tx, audience, id, true);
  if (!OPEN_STATES.includes(row.state)) throw inactive("This Site proposal was already decided.");
  if (row.lapsed) throw inactive("This Site proposal expired: proposals wait 30 days.");
  if (!want.includes(row.state))
    throw inactive(
      row.state === "awaiting_team"
        ? "This Site proposal waits for a Team admin's confirmation."
        : "This Site proposal already waits for the Site.",
    );
  return row;
}

/** Most proposals one list returns. */
export const SITE_PROPOSALS_LIST_MAX = 100;
/** Longest `cursor` a list accepts. */
export const SITE_PROPOSALS_CURSOR_MAX = 512;

/** A list's state filter: one state, or every closed one (decided, withdrawn, expired). */
export type ListState = SiteMemoryProposalState | "closed";

export interface ListFilter {
  readonly state?: ListState | undefined;
  readonly fromTeamId?: string | undefined;
  /** Only this person's proposals (a member's own list). */
  readonly proposerId?: string | undefined;
  readonly limit?: number | undefined;
  /** The previous page's `next_cursor` (KOBE-667). */
  readonly cursor?: string | undefined;
}

/** Keyset position (KOBE-667): the last proposal's creation time (µs) and id. */
const listCursor = makeCursorCodec(
  z.object({ us: z.string().regex(/^\d{1,20}$/), id: z.string().regex(/^[0-9a-f-]{36}$/) }),
);

const openNow = sql`(p.state IN ('awaiting_team', 'awaiting_site') AND p.expires_at > now())`;

const stateMatch = (state: ListState) =>
  state === "closed"
    ? sql`NOT ${openNow}`
    : state === "expired"
      ? sql`(p.state = 'expired' OR (p.state IN ('awaiting_team', 'awaiting_site') AND p.expires_at <= now()))`
      : OPEN_STATES.includes(state)
        ? sql`(p.state = ${state} AND p.expires_at > now())`
        : sql`p.state = ${state}`;

function where(audience: Audience, f: Omit<ListFilter, "limit" | "cursor">) {
  const parts = [visible(audience)];
  if (f.state) parts.push(stateMatch(f.state));
  if (f.fromTeamId) parts.push(sql`p.from_team_id = ${f.fromTeamId}`);
  if (f.proposerId) parts.push(sql`p.proposer_id = ${f.proposerId}`);
  return sql.join(parts, sql` AND `);
}

const stamp = sql`floor(extract(epoch FROM p.created_at) * 1000000)::bigint`;

export interface SiteProposalPage {
  readonly rows: SiteProposalRow[];
  /** Opaque; null on the last page. */
  readonly nextCursor: string | null;
}

/**
 * Open proposals oldest first (a queue); decided ones and mixed lists newest first. One page of
 * at most 100; `nextCursor` continues it (keyset on creation time and id, so rows made while
 * paging never repeat one).
 */
export async function listSiteProposals(
  tx: KaijuTx,
  audience: Audience,
  f: ListFilter,
): Promise<SiteProposalPage> {
  const ascending = f.state !== undefined && f.state !== "closed" && OPEN_STATES.includes(f.state);
  const limit = Math.min(f.limit ?? SITE_PROPOSALS_LIST_MAX, SITE_PROPOSALS_LIST_MAX);
  const at = f.cursor === undefined ? undefined : listCursor.decode(f.cursor);
  if (f.cursor !== undefined && !at) throw invalid("cursor is not one this list returned.");
  const after = at
    ? ascending
      ? sql` AND (${stamp}, p.id) > (${at.us}::bigint, ${at.id}::uuid)`
      : sql` AND (${stamp}, p.id) < (${at.us}::bigint, ${at.id}::uuid)`
    : sql``;
  const order = ascending ? sql`ASC` : sql`DESC`;
  const { rows } = await tx.execute<Raw & { stamp: string }>(sql`
    ${COLUMNS}, ${stamp}::text AS stamp ${FROM}
     WHERE ${where(audience, f)}${after}
     ORDER BY p.created_at ${order}, p.id ${order} LIMIT ${limit + 1}`);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page.map(toRow),
    nextCursor:
      rows.length > limit && last ? listCursor.encode({ us: last.stamp, id: last.id }) : null,
  };
}

/** How many proposals per state the audience sees (open ones past expiry count as expired). */
export async function countSiteProposals(
  tx: KaijuTx,
  audience: Audience,
  f: Omit<ListFilter, "state" | "limit" | "cursor">,
): Promise<Record<string, number>> {
  const { rows } = await tx.execute<{ state: string; n: number }>(sql`
    SELECT CASE WHEN p.state IN ('awaiting_team', 'awaiting_site') AND p.expires_at <= now()
                THEN 'expired' ELSE p.state END AS state, count(*)::int AS n
      FROM site_memory_proposals p WHERE ${where(audience, f)} GROUP BY 1`);
  return Object.fromEntries(rows.map((r) => [r.state, r.n]));
}
