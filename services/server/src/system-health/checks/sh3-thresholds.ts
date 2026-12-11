import { z } from "zod";

/**
 * The SH-3 checks' thresholds (KOBE-930, spec §4.3–4.5): defaults, their override shape and the
 * pairs that must stay ordered. `thresholds.ts` spreads each into its own tables, so the Helm
 * override (`systemHealth.thresholds.<check>.<key>`, D7) and its startup validation cover them.
 * Imports nothing from the system-health modules (they import this).
 */
export const SH3_DEFAULT_THRESHOLDS = {
  pg_connections: {
    /** Share of `max_connections` in use: yellow, then red. */
    shareYellow: 0.75,
    shareRed: 0.9,
  },
  pg_size: {
    /** Growth over the last 7 days (share of the size a week ago): yellow. Never red alone. */
    weeklyGrowthYellow: 0.2,
  },
  pg_disk: {
    /**
     * Fullest database volume (KOBE-966): yellow, then red. Lower than the workspace volumes':
     * Postgres needs room for WAL bursts (max_wal_size) and vacuum, and stops writing when full.
     */
    usedShareYellow: 0.75,
    usedShareRed: 0.85,
  },
  pg_long_tx: {
    /** Oldest open transaction (active or idle in transaction): yellow, then red. */
    minutesYellow: 5,
    minutesRed: 30,
  },
  backup_age: {
    /** Hours since the last completed backup: yellow, then red. */
    hoursYellow: 26,
    hoursRed: 72,
  },
  audit_chain: {
    /** Hours without a verified range of the audit chain: yellow. */
    unverifiedHoursYellow: 48,
  },
  connectors: {
    /** A connector failing its check this long (yellow first): red. */
    failingMinutesRed: 60,
  },
  embeddings: {
    /** Failed embedding calls in the last hour: yellow. */
    failuresYellow: 1,
  },
  mail: {
    /** Failed sends in the last hour: yellow. */
    failuresYellow: 1,
    /** The last this many sends all failed: red. */
    lastFailedRed: 5,
  },
  audit_forwarding: {
    /** Minutes since the forwarder last delivered while events wait: yellow, then red. */
    lagMinutesYellow: 15,
    lagMinutesRed: 120,
  },
  scheduler: {
    /** Minutes the oldest due schedule has waited to start: yellow, then red. */
    overdueMinutesYellow: 5,
    overdueMinutesRed: 30,
  },
  workspace_sync: {
    /** Minutes the oldest pending upload has waited: yellow, then red. */
    pendingMinutesYellow: 15,
    pendingMinutesRed: 120,
  },
  tls_expiry: {
    /** Days left on the certificate: yellow below, red below (red ≤ yellow). */
    daysYellow: 21,
    daysRed: 7,
  },
} as const;

const positive = z.number().positive();
const share = z.number().gt(0).lte(1);
const count = z.number().int().positive();

export const SH3_OVERRIDE_SHAPE = {
  pg_connections: z.strictObject({ shareYellow: share, shareRed: share }).partial(),
  pg_size: z.strictObject({ weeklyGrowthYellow: positive }).partial(),
  pg_disk: z.strictObject({ usedShareYellow: share, usedShareRed: share }).partial(),
  pg_long_tx: z.strictObject({ minutesYellow: positive, minutesRed: positive }).partial(),
  backup_age: z.strictObject({ hoursYellow: positive, hoursRed: positive }).partial(),
  audit_chain: z.strictObject({ unverifiedHoursYellow: positive }).partial(),
  connectors: z.strictObject({ failingMinutesRed: positive }).partial(),
  embeddings: z.strictObject({ failuresYellow: count }).partial(),
  mail: z.strictObject({ failuresYellow: count, lastFailedRed: count }).partial(),
  audit_forwarding: z
    .strictObject({ lagMinutesYellow: positive, lagMinutesRed: positive })
    .partial(),
  scheduler: z
    .strictObject({ overdueMinutesYellow: positive, overdueMinutesRed: positive })
    .partial(),
  workspace_sync: z
    .strictObject({ pendingMinutesYellow: positive, pendingMinutesRed: positive })
    .partial(),
  tls_expiry: z.strictObject({ daysYellow: positive, daysRed: positive }).partial(),
} as const;

/** [check, first key, second key]: the first must not exceed the second. */
export const SH3_ORDERED: readonly (readonly [string, string, string])[] = [
  ["pg_connections", "shareYellow", "shareRed"],
  ["pg_disk", "usedShareYellow", "usedShareRed"],
  ["pg_long_tx", "minutesYellow", "minutesRed"],
  ["backup_age", "hoursYellow", "hoursRed"],
  ["audit_forwarding", "lagMinutesYellow", "lagMinutesRed"],
  ["scheduler", "overdueMinutesYellow", "overdueMinutesRed"],
  ["workspace_sync", "pendingMinutesYellow", "pendingMinutesRed"],
  // Days left: red is the lower number.
  ["tls_expiry", "daysRed", "daysYellow"],
];
