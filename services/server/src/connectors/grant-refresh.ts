import { randomUUID } from "node:crypto";
import { type Envelope } from "@kaiju/db";
import { logger } from "../logger.js";
import { parseOauthBundle, serializeOauthBundle, type OauthBundle } from "./oauth/bundle.js";
import { sameUrl } from "./oauth/discovery.js";
import { OauthError, type OauthIo } from "./oauth/http.js";
import type { IssuerLookup } from "./oauth/issuer-cache.js";
import type { RefreshGate } from "./oauth/refresh-gate.js";
import { refreshAccessToken } from "./oauth/refresh.js";
import {
  isExpired,
  needsRefresh,
  openRow,
  refusal,
  serveIfValid,
  type DropReason,
  type GrantRow,
  type GrantStore,
  type RevealOutcome,
} from "./grant-read.js";

/**
 * Refreshing an OAuth grant (KOBE-110), serialised across server replicas by a lease in the row
 * (KOBE-778). With rotating refresh tokens (and reuse detection at the authorization server) a
 * refresh token may be spent once, so only the holder of the lease calls the token endpoint:
 *
 * 1. the caller already read the grant (`stale`) in a short transaction;
 * 2. concurrent callers in this process share one refresh ({@link RefreshGate}, capped, with a
 *    backoff after transient failures);
 * 3. a short transaction takes the lease: `refresh_lease_until = now() + lease`, a random owner,
 *    only while the row still holds `stale` and no live lease exists. No connection or lock is
 *    held while the authorization server is called;
 * 4. a replica that does not get the lease never calls the token endpoint: it re-reads the row
 *    until the holder stored the rotated bundle (served), the grant is gone, or the lease expired
 *    (then it tries to take the lease itself, within its wait);
 * 5. the holder writes the result with compare-and-set on its own lease and `stale` (retried a
 *    few times: the refresh token is spent once it is sent), releasing the lease; a refresh the
 *    server rejects for good drops the grant, also only under its own lease.
 *
 * The lease outlives the token request's deadline, so it cannot expire while its holder still
 * waits for an answer. After a failure with an unknown outcome (timeout, reset) it is kept until
 * it expires; only a definite error answer releases it early.
 */
export interface RefreshSupport {
  readonly io: OauthIo;
  readonly gate: RefreshGate;
  /** How long a lease lasts (default: the token request's deadline plus 5 s). */
  readonly leaseMs?: number;
  /** How long a replica waits for another's lease (default: the lease). */
  readonly leaseWaitMs?: number;
  /**
   * Which issuer the connector names now (KOBE-1014): a grant is refreshed only at the issuer
   * that issued it while the connector still uses it; unset: no check.
   */
  readonly issuers?: IssuerLookup;
}

/**
 * The token request's deadline for a refresh (KOBE-778, P2-29): well under the MCP proxy's
 * deadline for the whole grant call (`KAIJU_MCP_GRANT_TIMEOUT_MS`, 25 s), which must also cover
 * waiting for another replica's lease (this plus 5 s) and the refresh after it.
 */
export const REFRESH_TIMEOUT_MS = 5_000;

/** A forced refresh (the upstream refused the token) is skipped for a grant written this recently. */
export const FORCED_REFRESH_MIN_AGE_MS = 30_000;
/** Refresh failures after which the refresh token was certainly not spent. */
const DEFINITE_FAILURES: ReadonlySet<string> = new Set([
  "token_endpoint_error",
  "oauth_unsupported",
]);
/** How often a waiting replica re-reads a leased grant. */
const LEASE_POLL_MS = 100;
const WRITE_ATTEMPTS = 3;

const leaseMsOf = (support: RefreshSupport) => support.leaseMs ?? support.io.timeoutMs + 5_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Gives the lease back after a transient failure (the stored grant is unchanged). */
async function releaseLease(store: GrantStore, owner: string): Promise<void> {
  try {
    await store.releaseLease(owner);
  } catch (err) {
    // It expires on its own.
    logger.warn(
      { err, connectorId: store.subject.connectorId },
      "oauth refresh lease not released",
    );
  }
}

export function refreshAndReveal(
  envelope: Envelope,
  store: GrantStore,
  now: Date,
  support: RefreshSupport,
  stale: GrantRow,
): Promise<RevealOutcome> {
  const key = store.key;
  if (support.gate.inBackoff(key)) return serveIfValid(envelope, store, stale, now);
  return support.gate.run(key, () => refreshOnce(envelope, store, now, support, stale));
}

async function refreshOnce(
  envelope: Envelope,
  store: GrantStore,
  now: Date,
  support: RefreshSupport,
  stale: GrantRow,
): Promise<RevealOutcome> {
  const bundle = parseOauthBundle(envelope.openString(stale.sealed, store.context));
  if (!sameUrl(bundle.resource, stale.connectorUrl)) return openRow(envelope, store, stale);
  if (bundle.refresh_token === undefined) {
    return isExpired(stale, now)
      ? dropIfUnchanged(envelope, store, now, stale, "no_refresh_token")
      : openRow(envelope, store, stale);
  }
  // Grants are bound to their issuer (KOBE-1014): when the connector's server now names another
  // authorization server, the refresh token is never spent and the member signs in again there.
  if (support.issuers) {
    const current = await support.issuers.issuerOf(support.io, stale.connectorUrl);
    if (current !== undefined && current !== bundle.issuer) {
      return dropIfUnchanged(envelope, store, now, stale, "issuer_changed");
    }
  }
  const owner = randomUUID();
  const leaseMs = leaseMsOf(support);
  const waitUntil = Date.now() + (support.leaseWaitMs ?? leaseMs);
  let current = stale;
  for (;;) {
    if (await store.takeLease(current, owner, leaseMs)) {
      return refreshHolding(envelope, store, now, support, current, owner);
    }
    if (Date.now() >= waitUntil) return serveIfValid(envelope, store, current, now);
    await sleep(LEASE_POLL_MS);
    const row = await store.read();
    const refused = await refusal(store, row);
    if (refused) return refused;
    const fresh = row as GrantRow;
    // Another replica stored a rotated bundle: serve it (refreshing only if it is stale too).
    if (fresh.sealed !== current.sealed) {
      return needsRefresh(fresh, now)
        ? serveIfValid(envelope, store, fresh, now)
        : openRow(envelope, store, fresh);
    }
    current = fresh;
  }
}

/** Calls the token endpoint under the lease `owner` holds, and stores or drops the grant. */
async function refreshHolding(
  envelope: Envelope,
  store: GrantStore,
  now: Date,
  support: RefreshSupport,
  stale: GrantRow,
  owner: string,
): Promise<RevealOutcome> {
  const bundle = parseOauthBundle(envelope.openString(stale.sealed, store.context));
  let tokens;
  try {
    tokens = await refreshAccessToken(support.io, bundle, now);
  } catch (error) {
    if (error instanceof OauthError && error.code === "refresh_rejected") {
      // Nobody else spent this refresh token through Kaiju: we hold the lease.
      return dropIfUnchanged(envelope, store, now, stale, "rejected", owner);
    }
    // Release the lease only after a definite answer (an error status, or a URL refused before
    // anything was sent). After a timeout or a reset the server may already have rotated the
    // refresh token: the lease then stays until it expires, so no other replica replays the old
    // one at once (with reuse detection that revokes the whole family; review F2).
    if (error instanceof OauthError && DEFINITE_FAILURES.has(error.code)) {
      await releaseLease(store, owner);
    }
    support.gate.markFailed(store.key);
    logger.warn(
      {
        connectorId: store.subject.connectorId,
        source: store.source,
        code: error instanceof OauthError ? error.code : "error",
      },
      "oauth grant refresh failed; keeping the grant",
    );
    return serveIfValid(envelope, store, stale, now);
  }
  const sealed = envelope.seal(
    serializeOauthBundle({
      ...bundleWithoutVersion(bundle),
      access_token: tokens.accessToken,
      refresh_token: tokens.refreshToken ?? bundle.refresh_token,
      ...(tokens.scope === undefined ? {} : { scope: tokens.scope }),
    }),
    store.context,
  );
  const saved = await writeRefreshed(store, stale, owner, {
    sealed,
    expiresAt: tokens.expiresAt ?? defaultExpiry(now),
  });
  support.gate.clear(store.key);
  if (saved === "lost") return afterLostRace(envelope, store, now, stale);
  // Stored, or (the database failing after the token endpoint rotated) at least served.
  return {
    ok: true,
    credential: { kind: "oauth", accessToken: tokens.accessToken },
    source: store.source,
  };
}

/** An access token issued without `expires_in` is treated as valid this long (KOBE-778, P2-28). */
export const DEFAULT_TOKEN_LIFETIME_MS = 3600_000;
export const defaultExpiry = (now: Date): Date =>
  new Date(now.getTime() + DEFAULT_TOKEN_LIFETIME_MS);

/**
 * Compare-and-set on the lease and the bundle that was read, releasing the lease. Retried: the old
 * refresh token is already spent, so giving up on a transient database error loses the grant.
 */
async function writeRefreshed(
  store: GrantStore,
  stale: GrantRow,
  owner: string,
  next: { readonly sealed: string; readonly expiresAt: Date },
): Promise<"saved" | "lost" | "failed"> {
  for (let attempt = 1; attempt <= WRITE_ATTEMPTS; attempt += 1) {
    try {
      return (await store.writeRefreshed(stale, owner, next)) ? "saved" : "lost";
    } catch (err) {
      logger.warn(
        { err, connectorId: store.subject.connectorId, attempt },
        "oauth refreshed grant not stored yet",
      );
      if (attempt < WRITE_ATTEMPTS) await sleep(200 * attempt);
    }
  }
  logger.error(
    { connectorId: store.subject.connectorId },
    "oauth refreshed grant could not be stored",
  );
  return "failed";
}

function bundleWithoutVersion(bundle: OauthBundle): Omit<OauthBundle, "v"> {
  const { v: _v, ...rest } = bundle;
  return rest;
}

/**
 * The compare-and-set matched nothing: the grant was revoked or replaced, the user was
 * deactivated, or another replica refreshed. Re-read (liveness included) and serve what is stored.
 */
async function afterLostRace(
  envelope: Envelope,
  store: GrantStore,
  now: Date,
  stale: GrantRow,
): Promise<RevealOutcome> {
  const row = await store.read();
  const refused = await refusal(store, row);
  if (refused) return refused;
  const current = row as GrantRow;
  if (current.sealed === stale.sealed || needsRefresh(current, now)) {
    return serveIfValid(envelope, store, current, now);
  }
  return openRow(envelope, store, current);
}

/**
 * Drops a dead grant (audited, one transaction), unless it changed since it was read or another
 * replica holds a live refresh lease on it (`owner`: the caller's own lease, which does not count).
 */
async function dropIfUnchanged(
  envelope: Envelope,
  store: GrantStore,
  now: Date,
  stale: GrantRow,
  reason: DropReason,
  owner?: string,
): Promise<RevealOutcome> {
  if (await store.drop(stale, reason, owner)) return { ok: false, failure: "not_connected" };
  return afterLostRace(envelope, store, now, stale);
}
