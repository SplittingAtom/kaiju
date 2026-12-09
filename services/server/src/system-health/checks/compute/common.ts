import type { CheckResult, SystemCheckContext } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";

/**
 * Helpers shared by the SH-2 checks (KOBE-929). The engine (`../../checks.ts`) imports these
 * checks, so they import only types from it (a value import would be a cycle); the intervals and
 * the guide path are repeated here and pinned equal to the engine's by `common.test.ts`.
 */
export const FAST_MS = 60_000;
export const SLOW_MS = 10 * 60_000;
export const DOCS_PAGE = "/docs/admin/system-health";

export const docsAnchor = (id: string): string => `${DOCS_PAGE}#${id.replaceAll("_", "-")}`;

export const thresholdsOf = (ctx: Pick<SystemCheckContext, "thresholds">): SystemHealthThresholds =>
  ctx.thresholds ?? DEFAULT_THRESHOLDS;

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`;

export type Result = Omit<CheckResult, "id">;

export const unknown = (label: string): Result => ({ status: "unknown", label });

/** A feature the check needs is not set up (KOBE-948): listed, never counted. */
export const notConfigured = (reason: string): Result => ({
  status: "not_configured",
  label: reason,
});

/**
 * Says how many Workspaces could not be read (KOBE-950 ac-1): the result stands for the others.
 * Never names them (a namespace being deleted is routine) and never changes the status.
 */
export function withUnread(result: Result, failed: readonly unknown[]): Result {
  if (failed.length === 0) return result;
  return { ...result, label: `${result.label} (${plural(failed.length, "Workspace")} not read)` };
}

/** At most `max` names, then "and N more" (labels stay one line). */
export function someOf(names: readonly string[], max = 3): string {
  const unique = [...new Set(names)];
  if (unique.length <= max) return unique.join(", ");
  return `${unique.slice(0, max).join(", ")} and ${unique.length - max} more`;
}

/** Runs `fn` over `items`, at most `limit` at a time, keeping the order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
