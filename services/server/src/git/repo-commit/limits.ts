import type { KaijuDb } from "@kaiju/db";
import { checkRateLimit, type RateLimitRule } from "../../rate-limit.js";
import { GIT_REPO_COMMIT_ATTEMPT_RATE, GIT_REPO_COMMIT_RATE, type Refused } from "./types.js";

export const rateLimited = (retryAfterSeconds: number): Refused => ({
  status: "refused",
  error: "rate_limited",
  detail: `Too many commits to Repos. Try again in ${retryAfterSeconds} seconds.`,
  retryAfterSeconds,
});

class PeekDone extends Error {}

/** The limiter's verdict for one more hit, without taking it (the hit rolls back). */
async function peekRateLimit(
  db: KaijuDb,
  key: string,
  rule: RateLimitRule,
): Promise<{ readonly allowed: boolean; readonly retryAfterSeconds: number }> {
  let verdict = { allowed: true, retryAfterSeconds: 1 };
  try {
    await db.transaction(async (tx) => {
      verdict = await checkRateLimit(tx, key, rule, undefined, { prune: false });
      throw new PeekDone();
    });
  } catch (err) {
    if (!(err instanceof PeekDone)) throw err;
  }
  return verdict;
}

/**
 * Review N1: before the host is asked anything, the member must be under the commit limit (looked
 * at, not taken: L2, it is taken only when a commit goes out) and gets one attempt from the larger
 * attempt bucket. An over-limit member makes no host request at all.
 */
export async function limitsBeforeHost(db: KaijuDb, userId: string): Promise<Refused | undefined> {
  const commits = await peekRateLimit(db, `git-repo-commits:${userId}`, GIT_REPO_COMMIT_RATE);
  if (!commits.allowed) return rateLimited(commits.retryAfterSeconds);
  const attempts = await checkRateLimit(
    db,
    `git-repo-commit-attempts:${userId}`,
    GIT_REPO_COMMIT_ATTEMPT_RATE,
  );
  if (!attempts.allowed) return rateLimited(attempts.retryAfterSeconds);
  return undefined;
}
