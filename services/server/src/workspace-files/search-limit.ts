import type { RateLimitDb } from "@kaiju/db";
import { hitRateLimit } from "../rate-limit.js";

/**
 * Searches as members type (KOBE-223 S1): the workspace file search (the `@` picker and the
 * command palette) and the palette's note path search (KOBE-1059, MN-9) share one budget per
 * member, per minute.
 */
export const SEARCH_RATE_LIMIT = { windowMs: 60_000, max: 300 };

/** Counts one search of `userId`; false once the shared budget is spent (answer 429). */
export const hitSearchLimit = (db: RateLimitDb, userId: string): Promise<boolean> =>
  hitRateLimit(db, `workspace-search:${userId}`, SEARCH_RATE_LIMIT);
