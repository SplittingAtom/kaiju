import type { BundleSize } from "./bundles.ts";

/**
 * First-load JS budget (KOBE-1080): each route's gzipped first-load JS from `next build` against
 * a recorded baseline (`bundle-baseline.json`); a route more than the tolerance over its recorded
 * size fails. A route with no recorded size yet is held to the largest recorded route.
 */
export interface Baseline {
  readonly note: string;
  readonly gzipBytes: Readonly<Record<string, number>>;
}

export interface Overage {
  readonly route: string;
  readonly bytes: number;
  readonly baseline: number;
}

export interface BudgetResult {
  readonly ok: boolean;
  readonly over: readonly Overage[];
  /** Routes more than the tolerance under their baseline: worth recording, never a failure. */
  readonly shrunk: readonly Overage[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly unmeasured: readonly string[];
}

export const BASELINE_NOTE =
  "Gzipped first-load JS per route of `next build` (KOBE-1080). Regenerate with `node e2e/browser/perf/check-budget.ts --update` after `pnpm --filter @kaiju/web build`.";

const SHAPE = "not a bundle baseline (expected {note, gzipBytes: {route: number}})";

export function parseBaseline(json: unknown): Record<string, number> {
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw new Error(SHAPE);
  const sizes = (json as Record<string, unknown>)["gzipBytes"];
  if (typeof sizes !== "object" || sizes === null || Array.isArray(sizes)) throw new Error(SHAPE);
  const out: Record<string, number> = {};
  for (const [route, bytes] of Object.entries(sizes)) {
    if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) throw new Error(SHAPE);
    out[route] = bytes;
  }
  return out;
}

export function toBaseline(sizes: Readonly<Record<string, BundleSize>>): Baseline {
  const gzipBytes: Record<string, number> = {};
  for (const route of Object.keys(sizes).sort()) {
    const gz = sizes[route]?.gzipBytes;
    if (gz !== undefined) gzipBytes[route] = gz;
  }
  return { note: BASELINE_NOTE, gzipBytes };
}

export function checkBudget(
  baseline: Readonly<Record<string, number>>,
  sizes: Readonly<Record<string, BundleSize>>,
  tolerance: number,
): BudgetResult {
  const largest = Math.max(0, ...Object.values(baseline));
  const over: Overage[] = [];
  const shrunk: Overage[] = [];
  const added: string[] = [];
  const unmeasured: string[] = [];
  for (const route of Object.keys(sizes).sort()) {
    const bytes = sizes[route]?.gzipBytes;
    if (bytes === undefined) {
      unmeasured.push(route);
      continue;
    }
    const recorded = baseline[route];
    if (recorded === undefined) added.push(route);
    const limit = recorded ?? largest;
    if (bytes > limit * (1 + tolerance)) over.push({ route, bytes, baseline: limit });
    else if (recorded !== undefined && bytes < recorded * (1 - tolerance))
      shrunk.push({ route, bytes, baseline: recorded });
  }
  const removed = Object.keys(baseline)
    .filter((r) => !(r in sizes))
    .sort();
  return {
    ok: over.length === 0 && unmeasured.length === 0,
    over,
    shrunk,
    added,
    removed,
    unmeasured,
  };
}
