import { sql, type KaijuDb } from "@kaiju/db";
import {
  SYSTEM_CHECKS,
  type CheckStatus,
  type SystemCheckDef,
  type SystemCheckOutcome,
} from "./checks.js";

/**
 * Reads the runner's latest results (KOBE-928, spec §5.1) for the Site console home tile and, later,
 * the System health page: checks in registry order, titles from the registry. A result older than
 * `STALE_INTERVALS` of its check's interval (no replica has run the checks since: the runner is
 * down) answers `unknown`, never its old status. A check with no row yet is left out; rows of a
 * check no longer in the registry are ignored.
 */

export const STALE_INTERVALS = 3;
export const STALE_LABEL = "Not checked recently";

export interface LatestOutcome extends SystemCheckOutcome {
  readonly checkedAt: Date;
  /** When the stored status last changed (KOBE-931: the attention card's age). */
  readonly changedAt: Date;
}

export async function readLatestHealth(
  db: KaijuDb,
  now: Date,
  checks: readonly SystemCheckDef[] = SYSTEM_CHECKS,
): Promise<LatestOutcome[]> {
  const res = await db.execute<{
    check_id: string;
    status: CheckStatus;
    label: string;
    value: string | null;
    checked_at: Date | string;
    changed_at: Date | string;
  }>(sql`SELECT check_id, status, label, value, checked_at, changed_at FROM system_health_latest`);
  const rows = new Map(res.rows.map((r) => [r.check_id, r]));
  return checks.flatMap((c): LatestOutcome[] => {
    const r = rows.get(c.id);
    if (r === undefined) return [];
    const checkedAt = new Date(r.checked_at);
    const changedAt = new Date(r.changed_at);
    if (now.getTime() - checkedAt.getTime() > STALE_INTERVALS * c.intervalMs) {
      return [
        { id: c.id, title: c.title, status: "unknown", label: STALE_LABEL, checkedAt, changedAt },
      ];
    }
    return [
      {
        id: c.id,
        title: c.title,
        status: r.status,
        label: r.label,
        ...(r.value === null ? {} : { value: r.value }),
        checkedAt,
        changedAt,
      },
    ];
  });
}
