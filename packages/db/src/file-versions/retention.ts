import { sql } from "drizzle-orm";
import type { KaijuTx } from "../client.js";

/**
 * Retention of workspace file versions (KOBE-876, HTML iteration spec HI5): per file, the newest
 * `keepVersions` versions or those younger than `keepDays` days, whichever keeps more. Site
 * settings (`site_settings` rows), read by the retention pass each time it runs; no row means the
 * default. A stored value that is not a whole number within the limits also means the default,
 * so a bad row never shortens retention below the documented numbers by accident.
 */
export const FILE_VERSION_KEEP_VERSIONS_KEY = "workspace_file_versions.keep_versions";
export const FILE_VERSION_KEEP_DAYS_KEY = "workspace_file_versions.keep_days";

export interface FileVersionRetention {
  /** Newest versions kept per file whatever their age. */
  readonly keepVersions: number;
  /** Versions younger than this many days are kept whatever their number. */
  readonly keepDays: number;
}

/** The spec's defaults (HI5; accepted by Chris 2026-12-04). */
export const FILE_VERSION_RETENTION_DEFAULTS: FileVersionRetention = Object.freeze({
  keepVersions: 50,
  keepDays: 30,
});

export const FILE_VERSION_RETENTION_LIMITS = Object.freeze({
  keepVersions: Object.freeze({ min: 1, max: 1000 }),
  keepDays: Object.freeze({ min: 1, max: 3650 }),
});

function wholeNumber(
  value: string | undefined,
  limits: { readonly min: number; readonly max: number },
  fallback: number,
): number {
  if (value === undefined || !/^[0-9]{1,6}$/.test(value)) return fallback;
  const n = Number(value);
  return n >= limits.min && n <= limits.max ? n : fallback;
}

/** The settings from their stored rows (`key` -> `value`). */
export function parseFileVersionRetention(rows: ReadonlyMap<string, string>): FileVersionRetention {
  return {
    keepVersions: wholeNumber(
      rows.get(FILE_VERSION_KEEP_VERSIONS_KEY),
      FILE_VERSION_RETENTION_LIMITS.keepVersions,
      FILE_VERSION_RETENTION_DEFAULTS.keepVersions,
    ),
    keepDays: wholeNumber(
      rows.get(FILE_VERSION_KEEP_DAYS_KEY),
      FILE_VERSION_RETENTION_LIMITS.keepDays,
      FILE_VERSION_RETENTION_DEFAULTS.keepDays,
    ),
  };
}

/** Reads the Site settings (`site_settings` is site-wide: no team needed). */
export async function readFileVersionRetention(
  db: Pick<KaijuTx, "execute">,
): Promise<FileVersionRetention> {
  const res = await db.execute<{ key: string; value: string }>(sql`
    SELECT key, value FROM public.site_settings
     WHERE key IN (${FILE_VERSION_KEEP_VERSIONS_KEY}, ${FILE_VERSION_KEEP_DAYS_KEY})`);
  return parseFileVersionRetention(new Map(res.rows.map((r) => [r.key, r.value])));
}
