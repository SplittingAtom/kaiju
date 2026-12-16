/**
 * A short-lived answer cache (KOBE-850): the console homes refresh every 60 s and on focus, so
 * counts are cached briefly per caller. The key must cover everything the answer depends on
 * (console, team, the caller's permitted queues); permission checks always run before a lookup.
 */
export const ATTENTION_CACHE_MS = 15_000;
/** Bounded: old entries are dropped first once full. */
const MAX_ENTRIES = 500;

export interface TtlCache<T> {
  get(key: string, load: () => Promise<T>): Promise<T>;
  /** Whether `key` has a fresh answer (KOBE-978: misses are limited separately). */
  has(key: string): boolean;
}

export function ttlCache<T>(
  ttlMs: number = ATTENTION_CACHE_MS,
  clock: () => number = Date.now,
): TtlCache<T> {
  const entries = new Map<string, { readonly at: number; readonly value: Promise<T> }>();
  return {
    has(key) {
      const hit = entries.get(key);
      return hit !== undefined && clock() - hit.at < ttlMs;
    },
    async get(key, load) {
      const now = clock();
      const hit = entries.get(key);
      if (hit !== undefined && now - hit.at < ttlMs) return hit.value;
      entries.delete(key);
      if (entries.size >= MAX_ENTRIES) {
        const oldest = entries.keys().next();
        if (!oldest.done) entries.delete(oldest.value);
      }
      const value = load();
      entries.set(key, { at: now, value });
      // A failed load is not cached: the next call tries again.
      value.catch(() => {
        if (entries.get(key)?.value === value) entries.delete(key);
      });
      return value;
    },
  };
}
