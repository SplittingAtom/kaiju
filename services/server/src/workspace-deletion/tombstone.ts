import { DELETION_PLAN, deletionRoot, type TeamTable } from "@kaiju/db";
import { StepError, isKnownUnit, type DeletionProgress } from "./progress.js";

/**
 * The tombstone of a deleted Workspace (KOBE-796, spec delete-workspace §5.11, §5.14, Q4, Q7):
 * the slug it releases, where a failed nothing-left check sends the job back, and the summary the
 * `teams` row keeps. Pure: no database here.
 */

export const TOMBSTONE_SLUG_PREFIX = "deleted-";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `deleted-<first 20 hex of the id>`: within the slug check, unique as the id is (§5.14). */
export function tombstoneSlug(teamId: string): string {
  if (!UUID.test(teamId)) throw new StepError("tombstone: the team id is not a UUID");
  return `${TOMBSTONE_SLUG_PREFIX}${teamId.replace(/-/g, "").slice(0, 20)}`;
}

/** A slug only a tombstone takes: new Workspaces may not use it (it could block a tombstone). */
export function isReservedTeamSlug(slug: string): boolean {
  return slug.startsWith(TOMBSTONE_SLUG_PREFIX);
}

/**
 * The checks of the verification: every team table (`table:<name>`), the site-wide references
 * the settlement owns (`site:<table>`), the object folders, the namespace and the gateway.
 */
export type VerifyCheck =
  `table:${TeamTable}` | `site:${string}` | "objects" | "namespace" | "gateway";

/** Failed verifications in a row that rewind the job; after that it stays and failures add up. */
export const MAX_VERIFY_REWINDS = 3;

export interface RewindTarget {
  readonly unit: string;
  /** The step's own record to clear, so it runs again from its start. */
  readonly reset: "objects" | "kubernetes" | "settlement" | null;
}

/** The step that owns what a check found (§5.11: "the job retries the step that owns the table"). */
export function rewindTarget(check: VerifyCheck): RewindTarget | null {
  if (check === "gateway") return null; // the model sync removes it; no deletion step owns it
  if (check === "objects") return { unit: "step:object-storage", reset: "objects" };
  if (check === "namespace") return { unit: "step:kubernetes", reset: "kubernetes" };
  if (check.startsWith("site:")) return { unit: "step:settlement", reset: "settlement" };
  const table = check.slice("table:".length) as TeamTable;
  const root = deletionRoot(table);
  const plan = DELETION_PLAN[root];
  if (plan.kind !== "purged-by" && plan.step === "object-storage") {
    return { unit: "step:object-storage", reset: "objects" };
  }
  const unit = `table:${root}`;
  return { unit: isKnownUnit(unit) ? unit : "freeze", reset: null };
}

/**
 * A failed verification: the check and the count in a row are recorded; the first
 * {@link MAX_VERIFY_REWINDS} send the job back to the owning step (its record cleared), later ones
 * leave it at the verification, so the job's failures add up to the halt (§5.16).
 */
export function afterVerifyFailure(
  p: DeletionProgress,
  check: VerifyCheck,
  now: Date,
): DeletionProgress {
  const attempts = (p.verification?.attempts ?? 0) + 1;
  const verification = { failed: check, attempts, at: now.toISOString() };
  const target = attempts <= MAX_VERIFY_REWINDS ? rewindTarget(check) : null;
  if (!target) return { ...p, verification };
  return {
    ...p,
    unit: target.unit,
    verification,
    ...(target.reset ? { [target.reset]: null } : {}),
  };
}

export interface DeletionSummary {
  readonly counts: NonNullable<DeletionProgress["snapshot"]>["counts"] | null;
  readonly rows: Readonly<Record<string, number>>;
  readonly rowsTotal: number;
  readonly objects: { readonly deleted: number; readonly kept: number };
  readonly bytes: number | null;
  readonly spendByMonth: NonNullable<DeletionProgress["snapshot"]>["spendByMonth"];
  readonly spend: { readonly costUsd: number; readonly tokens: number };
  readonly firstActivityAt: string | null;
  readonly lastActivityAt: string | null;
  readonly settlement: Omit<NonNullable<DeletionProgress["settlement"]>, "phase"> | null;
}

/** Rounds a dollar sum to the column's ten decimals (floating sums drift). */
const dollars = (n: number) => Math.round(n * 1e10) / 1e10;

/**
 * `teams.deletion_summary` (§5.14, Q7): counts per area (as the freeze check found them, and rows
 * deleted per step), objects deleted and kept, bytes, spend and tokens by month with totals, first
 * and last activity, and what the settlement did. Ids and numbers only, never content.
 */
export function buildSummary(p: DeletionProgress): DeletionSummary {
  const snap = p.snapshot;
  const spendByMonth = snap?.spendByMonth ?? [];
  const settlement = p.settlement
    ? {
        proposalsWithdrawn: p.settlement.proposalsWithdrawn,
        proposalsKept: p.settlement.proposalsKept,
        submissionsWithdrawn: p.settlement.submissionsWithdrawn,
        grantsRevoked: p.settlement.grantsRevoked,
        mappingsDeleted: p.settlement.mappingsDeleted,
        pointersCleared: p.settlement.pointersCleared,
      }
    : null;
  return {
    counts: snap?.counts ?? null,
    rows: p.rows,
    rowsTotal: Object.values(p.rows).reduce((a, b) => a + b, 0),
    objects: {
      deleted: (p.objects?.drained ?? 0) + (p.objects?.deleted ?? 0),
      kept: p.objects?.kept ?? 0,
    },
    bytes: snap?.bytes ?? null,
    spendByMonth,
    spend: {
      costUsd: dollars(spendByMonth.reduce((a, m) => a + m.costUsd, 0)),
      tokens: spendByMonth.reduce((a, m) => a + m.tokens, 0),
    },
    firstActivityAt: snap?.firstActivityAt ?? null,
    lastActivityAt: snap?.lastActivityAt ?? null,
    settlement,
  };
}
