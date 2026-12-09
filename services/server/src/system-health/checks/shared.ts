import type { CheckStatus } from "../checks.js";

/**
 * Helpers for the SH-3 checks (KOBE-930). `checks.ts` imports these check lists to build
 * `SYSTEM_CHECKS`, so nothing here may import a value from `checks.ts` (the cycle would leave its
 * constants uninitialised while these modules load): the two intervals and the guide page are
 * repeated here and pinned equal to `checks.ts` by `shared.test.ts`.
 */

export const FAST_MS = 60_000;
export const SLOW_MS = 10 * 60_000;
export const DOCS_PAGE = "/docs/admin/system-health";

/** The check's anchor in the System health guide page (`pg_size` → `#pg-size`). */
export const docsFor = (id: string): string => `${DOCS_PAGE}#${id.replaceAll("_", "-")}`;

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

export interface Rated {
  readonly status: CheckStatus;
  readonly label: string;
  readonly value?: string;
}

/** A feature the check needs is not set up (KOBE-948): listed, never counted. */
export const notConfigured = (reason: string): Rated => ({
  status: "not_configured",
  label: reason,
});

/** A duration in words for a label: "45 s", "12 min", "3 h", "4 days". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 120) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h`;
  return plural(Math.round(h / 24), "day");
}

/** Bytes in words for a value: "512 MB", "3.4 GB". */
export function bytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export const toDate = (v: Date | string | null | undefined): Date | null =>
  v === null || v === undefined ? null : new Date(v);
