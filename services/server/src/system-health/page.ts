import { sql, type KaijuDb } from "@kaiju/db";
import {
  CHECK_CARDS,
  compareStatus,
  countsTowardStatus,
  STATUS_RANK,
  SYSTEM_CHECKS,
  worstStatus,
  type CheckCard,
  type CheckStatus,
  type SummaryStatus,
  type SystemCheckDef,
} from "./checks.js";
import { readLatestHealth } from "./latest.js";
import type { SystemHealthThresholds } from "./thresholds.js";

/**
 * The System health page's body (KOBE-931, spec §3): the overall status, the five cards, every
 * check of the registry grouped by card (worst first, `not_configured` last) with its threshold
 * text in force, link and guide anchor, and the 24 h history strip from the status transitions
 * (decision D8). Read from the runner's tables only: viewing runs no check.
 */

export const CARD_TITLES: Readonly<Record<CheckCard, string>> = {
  compute: "Compute",
  storage: "Storage",
  database: "Database",
  services: "Services",
  security: "Security",
};

/** The history strip: 96 cells of 15 minutes (24 h). */
export const HISTORY_CELLS = 96;
export const HISTORY_CELL_MS = 15 * 60_000;
export const NOT_CHECKED_LABEL = "Not checked yet";

export interface PageCheck {
  readonly id: string;
  readonly title: string;
  readonly card: CheckCard;
  readonly status: CheckStatus;
  readonly label: string;
  readonly value: string | null;
  readonly threshold: string | null;
  readonly href: string | null;
  readonly docs: string;
  readonly checkedAt: string | null;
  readonly changedAt: string | null;
}

export interface PageCard {
  readonly id: CheckCard;
  readonly title: string;
  readonly status: SummaryStatus;
  /** The worst counted row in a line ("Nodes: 1 of 3 nodes ready"). */
  readonly summary: string;
  readonly checkedAt: string | null;
}

export interface HealthPage {
  readonly status: SummaryStatus;
  /** The newest result of any check; null before the first pass. */
  readonly checkedAt: string | null;
  readonly cards: readonly PageCard[];
  readonly checks: readonly PageCheck[];
  readonly history: {
    readonly start: string;
    readonly cellMinutes: number;
    /** Per check id, oldest first: the worst status in each cell; null before its first result. */
    readonly cells: Readonly<Record<string, readonly (CheckStatus | null)[]>>;
  };
}

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const newest = (xs: readonly (string | null)[]): string | null =>
  xs.reduce<string | null>((a, x) => (x !== null && (a === null || x > a) ? x : a), null);

/** One card's line: the worst counted row, or what the card holds when nothing is wrong. */
export function cardSummary(rows: readonly PageCheck[]): string {
  const counted = rows.filter((r) => countsTowardStatus(r.status));
  if (counted.length === 0) return "Nothing set up to check";
  const worst = worstStatus(counted);
  if (worst === "green") {
    return counted.length === 1 ? "1 check OK" : `All ${counted.length} checks OK`;
  }
  const row = counted.find((r) => r.status === worst) as PageCheck;
  return `${row.title}: ${row.label}`;
}

type Transition = {
  readonly check_id: string;
  readonly to_status: CheckStatus;
  readonly at: Date | string;
};

/**
 * The strip per check: each cell holds the worst status in effect at any time within it (the
 * status at its start, and every transition inside). Exported for the tests.
 */
export function historyCells(
  transitions: readonly { readonly status: CheckStatus; readonly at: number }[],
  start: number,
): (CheckStatus | null)[] {
  const sorted = [...transitions].sort((a, b) => a.at - b.at);
  const cells: (CheckStatus | null)[] = [];
  let i = 0;
  let current: CheckStatus | null = null;
  for (let c = 0; c < HISTORY_CELLS; c += 1) {
    const from = start + c * HISTORY_CELL_MS;
    const to = from + HISTORY_CELL_MS;
    while (i < sorted.length && (sorted[i] as { at: number }).at <= from) {
      current = (sorted[i] as { status: CheckStatus }).status;
      i += 1;
    }
    let worst = current;
    while (i < sorted.length && (sorted[i] as { at: number }).at < to) {
      current = (sorted[i] as { status: CheckStatus }).status;
      if (worst === null || STATUS_RANK[current] > STATUS_RANK[worst]) worst = current;
      i += 1;
    }
    cells.push(worst);
  }
  return cells;
}

async function readHistory(
  db: KaijuDb,
  start: Date,
): Promise<Map<string, { status: CheckStatus; at: number }[]>> {
  const from = start.toISOString();
  // The transitions of the last 24 h, and each check's last one before (its status at the start).
  // Both on system_health_transitions_check_at_idx / _at_idx.
  const res = await db.execute<Transition>(sql`
    SELECT check_id, to_status, at FROM system_health_transitions WHERE at >= ${from}::timestamptz
    UNION ALL
    SELECT DISTINCT ON (check_id) check_id, to_status, at FROM system_health_transitions
     WHERE at < ${from}::timestamptz ORDER BY check_id, at DESC`);
  const out = new Map<string, { status: CheckStatus; at: number }[]>();
  for (const r of res.rows) {
    const list = out.get(r.check_id) ?? [];
    list.push({ status: r.to_status, at: new Date(r.at).getTime() });
    out.set(r.check_id, list);
  }
  return out;
}

/** Sort within a card: worst first, `not_configured` last, then registry order. */
function byStatus(order: ReadonlyMap<string, number>) {
  return (a: PageCheck, b: PageCheck) =>
    compareStatus(a.status, b.status) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0);
}

export async function readHealthPage(
  db: KaijuDb,
  now: Date,
  thresholds: SystemHealthThresholds,
  checks: readonly SystemCheckDef[] = SYSTEM_CHECKS,
): Promise<HealthPage> {
  const latest = new Map((await readLatestHealth(db, now, checks)).map((l) => [l.id, l]));
  const rows: PageCheck[] = checks.map((c) => {
    const l = latest.get(c.id);
    return {
      id: c.id,
      title: c.title,
      card: c.card,
      status: l?.status ?? "unknown",
      label: l?.label ?? NOT_CHECKED_LABEL,
      value: l?.value ?? null,
      threshold: c.threshold(thresholds),
      href: c.href,
      docs: c.docs,
      checkedAt: iso(l?.checkedAt),
      changedAt: iso(l?.changedAt),
    };
  });
  const order = new Map(checks.map((c, i) => [c.id, i]));
  const grouped = CHECK_CARDS.flatMap((card) =>
    rows.filter((r) => r.card === card).sort(byStatus(order)),
  );
  const cards = CHECK_CARDS.map((card): PageCard => {
    const mine = grouped.filter((r) => r.card === card);
    return {
      id: card,
      title: CARD_TITLES[card],
      status: worstStatus(mine),
      summary: cardSummary(mine),
      checkedAt: newest(mine.map((r) => r.checkedAt)),
    };
  });
  const start = new Date(now.getTime() - HISTORY_CELLS * HISTORY_CELL_MS);
  const history = await readHistory(db, start);
  const cells = Object.fromEntries(
    checks.map((c) => [c.id, historyCells(history.get(c.id) ?? [], start.getTime())]),
  );
  return {
    status: worstStatus(rows),
    checkedAt: newest(rows.map((r) => r.checkedAt)),
    cards,
    checks: grouped,
    history: { start: start.toISOString(), cellMinutes: HISTORY_CELL_MS / 60_000, cells },
  };
}
