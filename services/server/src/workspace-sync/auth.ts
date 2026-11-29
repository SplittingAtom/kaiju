import { eq, getMembership, teamStateOf, users, type KaijuDb } from "@kaiju/db";
import type { SessionTokenClaims } from "@kaiju/protocol";
import type { SandboxLiveness, SessionTokenVerifier } from "../sandbox-wire/types.js";

/**
 * Who is calling the workspace sync endpoints (KOBE-27): the same checks as the sandbox wire's
 * upgrade (KOBE-24) — a valid `kobe.sandbox-wire` token (HS256 pinned, audience exact, not
 * expired), the sandbox `sub` still live for (team, user), the account active and still a member.
 * Positive answers are cached briefly (each costs a Kubernetes read and two queries); a token's
 * expiry is always checked by `verify`.
 */
export interface SandboxCaller {
  readonly sandboxId: string;
  readonly teamId: string;
  readonly userId: string;
  /** A skill eval's sandbox (KOBE-325); only with `allowEval`. */
  readonly evalThreadId?: string;
}

export type AuthResult =
  | { readonly ok: true; readonly caller: SandboxCaller }
  | { readonly ok: false; readonly reason: "no_token" | "invalid" | "not_live" | "not_allowed" };

export interface SandboxAuthenticator {
  (authorization: string | undefined): Promise<AuthResult>;
  /**
   * Drops a user's cached answers at once: called on deactivation and team removal through the
   * sandbox bus's `user:<id>` hint, which reaches every replica (KOBE-24).
   */
  forget(userId: string): void;
}

/** Positive answers are reused this briefly; revocation hints clear them sooner. */
export const AUTH_CACHE_MS = 5_000;

export function createSandboxAuthenticator(options: {
  readonly db: KaijuDb;
  readonly verify: SessionTokenVerifier;
  readonly liveness: SandboxLiveness;
  readonly cacheMs?: number;
  readonly now?: () => number;
  /**
   * Whether a skill eval's sandbox (a token with `eval_thread`, KOBE-325) may call: false for
   * workspace sync (an eval sandbox never touches the member's durable workspace), true for skill
   * bundles and eval fixtures.
   */
  readonly allowEval?: boolean;
}): SandboxAuthenticator {
  const { db, verify, liveness, cacheMs = AUTH_CACHE_MS, now = () => Date.now() } = options;
  const allowed = new Map<string, number>();
  /** Bumped by `forget`: a lookup that started before a revocation never caches its answer. */
  const generations = new Map<string, number>();

  const principalAllowed = async (c: SandboxCaller): Promise<boolean> => {
    const key = `${c.teamId}:${c.userId}:${c.sandboxId}`;
    const until = allowed.get(key);
    if (until !== undefined && until > now()) return true;
    allowed.delete(key);
    const generation = generations.get(c.userId) ?? 0;
    const [account] = await db
      .select({ deactivatedAt: users.deactivatedAt })
      .from(users)
      .where(eq(users.id, c.userId));
    if (!account || account.deactivatedAt !== null) return false;
    if ((await getMembership(db, c.teamId, c.userId)) === null) return false;
    // A Workspace being deleted (or deleted) takes no sync and serves no bundle (KOBE-789 review
    // R2); one pending deletion still does, so a sandbox stopping at the approval finishes its
    // last sync.
    const state = await teamStateOf(db, c.teamId);
    if (state !== "active" && state !== "pending_deletion") return false;
    if (allowed.size > 10_000) allowed.clear();
    if ((generations.get(c.userId) ?? 0) === generation) allowed.set(key, now() + cacheMs);
    return true;
  };

  const authenticate = async (authorization: string | undefined): Promise<AuthResult> => {
    const match = /^Bearer ([A-Za-z0-9._~+/=-]{1,4096})$/.exec(authorization ?? "");
    if (!match?.[1]) return { ok: false, reason: "no_token" };
    let claims: SessionTokenClaims;
    try {
      claims = verify(match[1]);
    } catch {
      return { ok: false, reason: "invalid" };
    }
    if (claims.eval_thread !== undefined && options.allowEval !== true)
      return { ok: false, reason: "not_live" };
    const caller: SandboxCaller = {
      sandboxId: claims.sub,
      teamId: claims.team_id,
      userId: claims.user_id,
      ...(claims.eval_thread === undefined ? {} : { evalThreadId: claims.eval_thread }),
    };
    if (!(await liveness.isLive(caller))) return { ok: false, reason: "not_live" };
    if (!(await principalAllowed(caller))) return { ok: false, reason: "not_allowed" };
    return { ok: true, caller };
  };
  return Object.assign(authenticate, {
    forget(userId: string) {
      if (generations.size > 10_000) generations.clear();
      generations.set(userId, (generations.get(userId) ?? 0) + 1);
      for (const key of allowed.keys()) if (key.split(":")[1] === userId) allowed.delete(key);
    },
  });
}
