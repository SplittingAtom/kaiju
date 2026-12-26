import type { KaijuDb, KaijuTx, sql } from "@kaiju/db";

type SQL = ReturnType<typeof sql>;

/**
 * "Needs your attention" on the Workspace and Site console homes (KOBE-850, AO-1): one entry per
 * queue the caller may act on, counted with one cheap aggregate each. A queue the caller lacks the
 * permission for is left out (never shown as zero); a permitted empty queue has count 0 and the
 * page shows no card for it.
 */

/** Pending approvals (someone waits on a decision) or other things to look at. */
export type AttentionCategory = "approval" | "attention";

export const TEAM_ATTENTION_KINDS = [
  "skill_reviews",
  "skill_promotions",
  "memory_proposals",
  "site_memory_confirmations",
  "egress_requests",
  "agent_roster_proposals",
  "connectors_failing",
  "budgets_over_warning",
  "schedules_paused",
] as const;

export const SITE_ATTENTION_KINDS = [
  "registry_reviews",
  "site_memory_proposals",
  "egress_requests",
  "break_glass_requests",
  "portable_break_glass_requests",
  "legal_hold_requests",
  "agent_roster_proposals",
  // KOBE-788..799 (Workspace deletion requests) adds "workspace_deletion_requests" here, with
  // its count in site.ts's SITE_QUEUES, once the requests exist.
  "connector_templates_drifted",
  // KOBE-1018 (Skills over MCP): connector skills waiting for a Site admin's review.
  "connector_skills_review",
  // KOBE-1026: connector prompts (proposed or drifted) waiting for a Site admin's review.
  "connector_prompts_review",
  // KOBE-1122: connector resource templates (new, or changed since approved) to review.
  "connector_resource_templates_review",
  "connectors_failing",
  "budget_over_warning",
  "team_reconcile_failed",
  // KOBE-931 (system-health §7): red rows on the System health page; no email (D5).
  "system_health_problems",
] as const;

export type TeamAttentionKind = (typeof TEAM_ATTENTION_KINDS)[number];
export type SiteAttentionKind = (typeof SITE_ATTENTION_KINDS)[number];

/**
 * One queue on a console home. A queue whose count failed (a query error) comes back with
 * `count: null` and `error: true`, so the other queues still show (KOBE-850 review M2).
 */
export interface AttentionQueue<K extends string = string> {
  readonly kind: K;
  readonly category: AttentionCategory;
  readonly count: number | null;
  /** ISO time of the oldest item waiting; null when the queue is empty. */
  readonly oldestAt: string | null;
  /**
   * The existing page that handles the queue, with its filter where the page takes one; null when
   * no page shows the detail (the card then says where to look).
   */
  readonly href: string | null;
  readonly error?: true;
}

interface QueueHead<K extends string> {
  readonly kind: K;
  readonly category: AttentionCategory;
  readonly href: string | null;
}

/** A counted queue, or its failure (logged once here; no detail reaches the caller). */
export async function settle<K extends string>(
  q: QueueHead<K>,
  count: () => Promise<Tally>,
  onError: (kind: K, err: unknown) => void,
): Promise<AttentionQueue<K>> {
  const head = { kind: q.kind, category: q.category, href: q.href };
  try {
    return { ...head, ...(await count()) };
  } catch (err) {
    onError(q.kind, err);
    return { ...head, count: null, oldestAt: null, error: true };
  }
}

export interface Tally {
  readonly count: number;
  readonly oldestAt: string | null;
}

export const EMPTY_TALLY: Tally = { count: 0, oldestAt: null };

const iso = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * Runs `SELECT count(*)::int AS n, min(<ts>) AS oldest …` and reads it as a tally. The query must
 * name those two columns.
 */
export async function tally(db: KaijuDb | KaijuTx, query: SQL): Promise<Tally> {
  const { rows } = await db.execute<{ n: number | string | null; oldest: unknown }>(query);
  const row = rows[0];
  return { count: Number(row?.n ?? 0), oldestAt: iso(row?.oldest) };
}

/** Adds tallies (the site's per-team sums): counts add up, the oldest wins. */
export function addTallies(all: readonly Tally[]): Tally {
  let count = 0;
  let oldest: string | null = null;
  for (const t of all) {
    count += t.count;
    if (t.oldestAt !== null && (oldest === null || t.oldestAt < oldest)) oldest = t.oldestAt;
  }
  return { count, oldestAt: oldest };
}
