import { periodStarts, sql, type KaijuDb } from "@kaiju/db";
import type { CheckStatus, SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";
import { docsFor, duration, FAST_MS, plural, toDate, type Rated } from "../shared.js";

/**
 * Site budget and connectors (KOBE-930, spec §4.4): the same records the Site console's
 * "Needs your attention" queues count (KOBE-850), read as Site tables.
 */

// --- site_budget -----------------------------------------------------------------------------

/** The highest Site budget threshold crossed in the current day or month (80 or 100), or null. */
export async function readSiteBudget(db: KaijuDb, now: Date): Promise<number | null> {
  const starts = periodStarts(now);
  const res = await db.execute<{ crossed: number | null }>(sql`
    SELECT max(threshold)::int AS crossed FROM budget_alerts
     WHERE scope = 'site'
       AND ((period = 'month' AND period_start = ${starts.month}::date)
         OR (period = 'day' AND period_start = ${starts.day}::date))`);
  const v = res.rows[0]?.crossed;
  return v === null || v === undefined ? null : Number(v);
}

export function rateSiteBudget(crossed: number | null): Rated {
  if (crossed === null) return { status: "green", label: "Within the Site budget" };
  if (crossed >= 100) return { status: "red", label: "Site budget used up", value: "100 %" };
  return {
    status: "yellow",
    label: `Site budget past its ${crossed} % warning`,
    value: `${crossed} %`,
  };
}

export const siteBudgetCheck: SystemCheckDef = {
  id: "site_budget",
  title: "Site budget",
  card: "services",
  intervalMs: FAST_MS,
  href: "/admin/site/usage",
  docs: docsFor("site_budget"),
  threshold: () => "Problem: past 100 % of a Site budget; warning: past its 80 % warning",
  run: async (ctx) => rateSiteBudget(await readSiteBudget(ctx.db, ctx.now)),
};

// --- connectors ------------------------------------------------------------------------------

export interface ConnectorFacts {
  /** Registered remote connectors in use (active, not removed, not built in). */
  readonly total: number;
  /** Of those, failing their periodic check (`refresh_skipped`). */
  readonly failing: number;
  /** This check's own previous result: its status and since when (to tell "failing > 1 h"). */
  readonly previous: { readonly status: CheckStatus; readonly since: Date } | null;
}

export async function readConnectors(db: KaijuDb): Promise<ConnectorFacts> {
  const res = await db.execute<{
    total: number;
    failing: number;
    status: CheckStatus | null;
    since: Date | string | null;
  }>(sql`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE refresh_skipped IS NOT NULL)::int AS failing,
           (SELECT status FROM system_health_latest WHERE check_id = 'connectors') AS status,
           (SELECT changed_at FROM system_health_latest WHERE check_id = 'connectors') AS since
      FROM connectors
     WHERE deleted_at IS NULL AND status = 'active' AND builtin IS NULL`);
  const r = res.rows[0];
  const since = toDate(r?.since);
  return {
    total: Number(r?.total ?? 0),
    failing: Number(r?.failing ?? 0),
    previous: r?.status && since ? { status: r.status, since } : null,
  };
}

/**
 * Yellow while some connector fails its check; red once that has lasted `failingMinutesRed`
 * (measured from when this check turned yellow, its own record) and while it goes on.
 */
export function rateConnectors(f: ConnectorFacts, now: Date, t: SystemHealthThresholds): Rated {
  if (f.total === 0) return { status: "green", label: "No connectors registered" };
  if (f.failing === 0) {
    return { status: "green", label: `All ${plural(f.total, "connector")} passing their check` };
  }
  const value = `${f.failing} of ${f.total}`;
  const p = f.previous;
  const longMs = t.connectors.failingMinutesRed * 60_000;
  const failingFor =
    p?.status === "red" ? Infinity : p?.status === "yellow" ? now.getTime() - p.since.getTime() : 0;
  if (failingFor >= longMs) {
    const label = `${f.failing} of ${plural(f.total, "connector")} failing their check for over ${duration(longMs)}`;
    return { status: "red", label, value };
  }
  return {
    status: "yellow",
    label: `${f.failing} of ${plural(f.total, "connector")} failing their check`,
    value,
  };
}

export const connectorsCheck: SystemCheckDef = {
  id: "connectors",
  title: "Connectors",
  card: "services",
  intervalMs: FAST_MS,
  href: "/admin/site/connectors",
  docs: docsFor("connectors"),
  threshold: ({ connectors: c }) =>
    `Problem: a connector failing its check for over ${c.failingMinutesRed} min; warning: any failing`,
  run: async (ctx) =>
    rateConnectors(await readConnectors(ctx.db), ctx.now, ctx.thresholds ?? DEFAULT_THRESHOLDS),
};
