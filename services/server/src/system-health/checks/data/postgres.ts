import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_MIGRATIONS_FOLDER, sql, type KaijuDb } from "@kaiju/db";
import type { SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, percent, type SystemHealthThresholds } from "../../thresholds.js";
import { bytes, docsFor, duration, FAST_MS, SLOW_MS, type Rated } from "../shared.js";

/**
 * Database checks on Postgres itself (KOBE-930, spec §4.3): connections, size and its growth, the
 * oldest open transaction and the migration head. Catalog reads as the app role; the oldest
 * transaction of other roles' sessions needs `pg_read_all_stats` (D4), else the check says so.
 */

const thresholdsOf = (t: SystemHealthThresholds | undefined) => t ?? DEFAULT_THRESHOLDS;

// --- pg_connections --------------------------------------------------------------------------

export interface ConnectionFacts {
  readonly used: number;
  readonly max: number;
}

export const CONNECTIONS_QUERY = sql`
  SELECT (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend')::int AS used,
         current_setting('max_connections')::int AS max`;

export async function readConnections(db: KaijuDb): Promise<ConnectionFacts> {
  const res = await db.execute<{ used: number; max: number }>(CONNECTIONS_QUERY);
  return { used: Number(res.rows[0]?.used ?? 0), max: Number(res.rows[0]?.max ?? 0) };
}

export function rateConnections(f: ConnectionFacts, t: SystemHealthThresholds): Rated {
  if (f.max <= 0) return { status: "unknown", label: "Connection limit not readable" };
  const share = f.used / f.max;
  const label = `${f.used} of ${f.max} connections in use`;
  const value = percent(share);
  const c = t.pg_connections;
  if (share >= c.shareRed) return { status: "red", label, value };
  if (share >= c.shareYellow) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

export const pgConnectionsCheck: SystemCheckDef = {
  id: "pg_connections",
  title: "Database connections",
  card: "database",
  intervalMs: FAST_MS,
  href: null,
  docs: docsFor("pg_connections"),
  threshold: ({ pg_connections: c }) =>
    `Problem: ${percent(c.shareRed)} of max_connections in use; warning: ${percent(c.shareYellow)}`,
  run: async (ctx) => rateConnections(await readConnections(ctx.db), thresholdsOf(ctx.thresholds)),
};

// --- pg_size ---------------------------------------------------------------------------------

/** One size sample a day, the last 8 days, for the weekly growth (Site setting, job-written). */
export const PG_SIZE_SAMPLES_KEY = "system_health.pg_size_samples";
const KEEP_DAYS = 8;
const WEEK_MS = 7 * 86_400_000;

export interface SizeSample {
  readonly day: string;
  readonly bytes: number;
}

export interface SizeFacts {
  readonly bytes: number;
  /** The newest sample at least 7 days old, if any. */
  readonly weekAgo: SizeSample | null;
}

export function parseSamples(raw: string | undefined): SizeSample[] {
  if (raw === undefined) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter(
      (s): s is SizeSample =>
        typeof s === "object" &&
        s !== null &&
        typeof (s as SizeSample).day === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test((s as SizeSample).day) &&
        typeof (s as SizeSample).bytes === "number" &&
        Number.isFinite((s as SizeSample).bytes),
    );
  } catch {
    return [];
  }
}

/** Today's sample replaces an earlier one of the same day; samples older than 8 days drop out. */
export function nextSamples(samples: readonly SizeSample[], now: Date, size: number): SizeSample[] {
  const day = now.toISOString().slice(0, 10);
  const oldest = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  return [...samples.filter((s) => s.day !== day && s.day >= oldest), { day, bytes: size }].sort(
    (a, b) => a.day.localeCompare(b.day),
  );
}

export function weekAgoSample(samples: readonly SizeSample[], now: Date): SizeSample | null {
  const cutoff = new Date(now.getTime() - WEEK_MS).toISOString().slice(0, 10);
  const old = samples.filter((s) => s.day <= cutoff);
  return old.length === 0 ? null : (old[old.length - 1] as SizeSample);
}

export async function readSize(db: KaijuDb, now: Date): Promise<SizeFacts> {
  const res = await db.execute<{ size: string | number; samples: string | null }>(sql`
    SELECT pg_database_size(current_database())::text AS size,
           (SELECT value FROM site_settings WHERE key = ${PG_SIZE_SAMPLES_KEY}) AS samples`);
  const size = Number(res.rows[0]?.size ?? 0);
  const samples = parseSamples(res.rows[0]?.samples ?? undefined);
  const next = nextSamples(samples, now, size);
  await db.execute(sql`
    INSERT INTO site_settings (key, value) VALUES (${PG_SIZE_SAMPLES_KEY}, ${JSON.stringify(next)})
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()`);
  return { bytes: size, weekAgo: weekAgoSample(samples, now) };
}

export function rateSize(f: SizeFacts, t: SystemHealthThresholds): Rated {
  const value = bytes(f.bytes);
  if (f.weekAgo === null || f.weekAgo.bytes <= 0) {
    return { status: "green", label: `${value}; weekly growth not known yet`, value };
  }
  const growth = (f.bytes - f.weekAgo.bytes) / f.weekAgo.bytes;
  const label = `${value}, ${growth >= 0 ? "+" : ""}${percent(growth)} in 7 days`;
  // Never red on size alone: Kaiju cannot see the database's free disk (spec §4.3).
  return { status: growth > t.pg_size.weeklyGrowthYellow ? "yellow" : "green", label, value };
}

export const pgSizeCheck: SystemCheckDef = {
  id: "pg_size",
  title: "Database size",
  card: "database",
  intervalMs: SLOW_MS,
  href: "/admin/site/retention",
  docs: docsFor("pg_size"),
  threshold: ({ pg_size: s }) =>
    `Warning: grew more than ${percent(s.weeklyGrowthYellow)} in 7 days (never a problem alone)`,
  run: async (ctx) => rateSize(await readSize(ctx.db, ctx.now), thresholdsOf(ctx.thresholds)),
};

// --- pg_long_tx ------------------------------------------------------------------------------

export type LongTxFacts =
  { readonly visible: false } | { readonly visible: true; readonly oldestMs: number | null };

/** The privilege check and the oldest open transaction other than this one, in one round trip. */
export const LONG_TX_QUERY = sql`
  SELECT (pg_has_role(current_user, 'pg_read_all_stats', 'USAGE')
          OR (SELECT rolsuper FROM pg_roles WHERE rolname = current_user)) AS visible,
         (SELECT extract(epoch FROM clock_timestamp() - min(xact_start)) * 1000
            FROM pg_stat_activity
           WHERE backend_type = 'client backend' AND pid <> pg_backend_pid()
             AND state IN ('active', 'idle in transaction', 'idle in transaction (aborted)')
             AND xact_start IS NOT NULL)::float8 AS oldest_ms`;

export async function readLongTx(db: KaijuDb): Promise<LongTxFacts> {
  const res = await db.execute<{ visible: boolean; oldest_ms: number | string | null }>(
    LONG_TX_QUERY,
  );
  const r = res.rows[0];
  if (r?.visible !== true) return { visible: false };
  return { visible: true, oldestMs: r.oldest_ms === null ? null : Number(r.oldest_ms) };
}

export function rateLongTx(f: LongTxFacts, t: SystemHealthThresholds): Rated {
  if (!f.visible) return { status: "unknown", label: "Needs pg_read_all_stats" };
  if (f.oldestMs === null) return { status: "green", label: "No open transactions" };
  const value = duration(f.oldestMs);
  const label = `Oldest open transaction: ${value}`;
  const min = f.oldestMs / 60_000;
  if (min > t.pg_long_tx.minutesRed) return { status: "red", label, value };
  if (min > t.pg_long_tx.minutesYellow) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

export const pgLongTxCheck: SystemCheckDef = {
  id: "pg_long_tx",
  title: "Long transactions",
  card: "database",
  intervalMs: FAST_MS,
  href: null,
  docs: docsFor("pg_long_tx"),
  threshold: ({ pg_long_tx: l }) =>
    `Problem: a transaction open over ${l.minutesRed} min; warning: over ${l.minutesYellow} min`,
  run: async (ctx) => rateLongTx(await readLongTx(ctx.db), thresholdsOf(ctx.thresholds)),
};

// --- migrations ------------------------------------------------------------------------------

let bundled: number | undefined;

/** The newest migration in this image's journal (read once). */
export function bundledMigrationWhen(): number {
  if (bundled === undefined) {
    const journal = JSON.parse(
      readFileSync(join(DEFAULT_MIGRATIONS_FOLDER, "meta", "_journal.json"), "utf8"),
    ) as { entries: { when: number }[] };
    bundled = Math.max(...journal.entries.map((e) => e.when));
  }
  return bundled;
}

export type MigrationFacts =
  | { readonly known: false }
  | { readonly known: true; readonly applied: number; readonly bundled: number };

export async function readMigrations(
  db: KaijuDb,
  bundledWhen: () => number,
): Promise<MigrationFacts> {
  // The marker the migrate Job writes with the app role's grants (the app role reads only this
  // table of the `drizzle` schema): the newest applied migration whose grants are in place.
  const res = await db
    .execute<{ applied: string | null }>(
      sql`SELECT max(migration_when)::text AS applied FROM drizzle.kobe_grants_applied`,
    )
    .catch(() => null);
  const applied = res?.rows[0]?.applied;
  if (applied === null || applied === undefined) return { known: false };
  return { known: true, applied: Number(applied), bundled: bundledWhen() };
}

export function rateMigrations(f: MigrationFacts): Rated {
  if (!f.known) return { status: "unknown", label: "Migration record not readable" };
  if (f.applied < f.bundled) {
    return { status: "red", label: "Database schema is behind this server version" };
  }
  if (f.applied > f.bundled) {
    return { status: "yellow", label: "Database schema is ahead of this server (rolled back?)" };
  }
  return { status: "green", label: "Schema matches this server version" };
}

export const migrationsCheck: SystemCheckDef = {
  id: "migrations",
  title: "Migrations",
  card: "database",
  intervalMs: FAST_MS,
  href: null,
  docs: docsFor("migrations"),
  threshold: () => "Problem: schema behind the server version; warning: ahead (a rollback)",
  run: async (ctx) =>
    rateMigrations(await readMigrations(ctx.db, ctx.bundledMigration ?? bundledMigrationWhen)),
};
