import {
  and,
  eq,
  inArray,
  isNull,
  lt,
  memberConnectorCredentials,
  or,
  sql,
  withTeam,
  withUser,
  Envelope,
  SYSTEM_ACTOR,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import {
  auditRefusal,
  liveChain,
  type GrantLookup,
  type GrantStore,
  type Subject,
} from "./grant-read.js";
import { urlSha256 } from "./site-key.js";
import { WRITE_LOCK_TIMEOUT } from "./team-grant-store.js";

/**
 * A member's Site credential (KOBE-934, docs/specs/site-member-credentials.md): one per member and
 * connector in `member_connector_credentials`, a user table whose rows only `withUser()` of that
 * member can see. Used in a team when the member has no grant there and the team's switch
 * `member_site_credentials` is on. Read and written only for the member themself: the user id
 * comes from the signed-in session or the verified sandbox principal, never from a request field.
 */

/** A Site record has no team: the envelope binds to the nil team id, the user and the connector. */
const SITE_TEAM = "00000000-0000-0000-0000-000000000000";

/** Envelope binding: a sealed Site credential opens only for this user and connector. */
export function siteCredentialContext(userId: string, connectorId: string) {
  return {
    teamId: SITE_TEAM,
    kind: "member_site_credential",
    recordId: `${userId}:${connectorId}`,
  } as const;
}

const ownRow = (userId: string, connectorId: string) =>
  and(
    eq(memberConnectorCredentials.userId, userId),
    eq(memberConnectorCredentials.connectorId, connectorId),
  );

/** No live lease, or `owner`'s own. */
const leaseFree = (owner?: string) =>
  or(
    isNull(memberConnectorCredentials.refreshLeaseUntil),
    lt(memberConnectorCredentials.refreshLeaseUntil, sql`now()`),
    ...(owner === undefined ? [] : [eq(memberConnectorCredentials.refreshLeaseOwner, owner)]),
  );

/** A Site credential fact for a run's connectors (no secret column read). */
export interface SiteCredentialFact {
  readonly connectorId: string;
  readonly kind: "api_key" | "oauth";
  readonly expiresAt: Date | null;
  /** SHA-256 of the URL it was set for: it counts only while the connector still has that URL. */
  readonly urlSha256: string;
}

/** Reads a member's Site credential facts (in their own `withUser()` transaction). */
export type SiteFactsReader = (userId: string) => Promise<SiteCredentialFact[]>;

/** The member's Site credential facts, in their own `withUser()` transaction. */
export async function loadSiteCredentialFacts(
  db: KaijuDb,
  userId: string,
  connectorIds?: readonly string[],
): Promise<SiteCredentialFact[]> {
  if (connectorIds !== undefined && connectorIds.length === 0) return [];
  return withUser(db, userId, (tx) =>
    tx
      .select({
        connectorId: memberConnectorCredentials.connectorId,
        kind: memberConnectorCredentials.kind,
        expiresAt: memberConnectorCredentials.expiresAt,
        urlSha256: memberConnectorCredentials.urlSha256,
      })
      .from(memberConnectorCredentials)
      .where(
        and(
          eq(memberConnectorCredentials.userId, userId),
          connectorIds === undefined
            ? undefined
            : inArray(memberConnectorCredentials.connectorId, [...connectorIds]),
        ),
      ),
  );
}

/** Whether a fact belongs to the connector as it is now (same URL, same auth kind). */
export const factMatches = (
  fact: SiteCredentialFact,
  connector: { readonly url: string; readonly authKind: string },
): boolean => fact.kind === connector.authKind && fact.urlSha256 === urlSha256(connector.url);

/**
 * The Site credential for a run in `subject.teamId`, if the whole chain is live: the same team
 * checks as a grant (in the team's transaction), then the team's switch, then the row in the
 * member's own `withUser()` transaction, of the connector's kind and set for its current URL.
 */
export async function readSiteCredential(db: KaijuDb, subject: Subject): Promise<GrantLookup> {
  const connector = await withTeam(db, subject.teamId, (tx) => liveChain(tx, subject));
  if (typeof connector === "string") return connector;
  if (!connector.memberSiteCredentials) return "not_connected";
  const [row] = await withUser(db, subject.userId, (tx) =>
    tx
      .select({
        sealed: memberConnectorCredentials.sealed,
        kind: memberConnectorCredentials.kind,
        expiresAt: memberConnectorCredentials.expiresAt,
        updatedAt: memberConnectorCredentials.updatedAt,
        urlSha256: memberConnectorCredentials.urlSha256,
      })
      .from(memberConnectorCredentials)
      .where(ownRow(subject.userId, subject.connectorId)),
  );
  if (!row || row.kind !== connector.authKind || row.urlSha256 !== urlSha256(connector.url)) {
    return "not_connected";
  }
  return {
    sealed: row.sealed,
    kind: row.kind,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
    connectorUrl: connector.url,
    connectorName: connector.name,
  };
}

/** Deletes rows in the member's own transaction; returns the connector ids deleted. */
export async function deleteOwnRows(
  tx: KaijuTx,
  userId: string,
  connectorId?: string,
): Promise<string[]> {
  const removed = await tx
    .delete(memberConnectorCredentials)
    .where(
      connectorId === undefined
        ? eq(memberConnectorCredentials.userId, userId)
        : ownRow(userId, connectorId),
    )
    .returning({ connectorId: memberConnectorCredentials.connectorId });
  return removed.map((r) => r.connectorId).sort();
}

/**
 * A member's Site credential as used by a run in one team (KOBE-934): liveness in that team, the
 * row and its KOBE-778 lease in the member's own `withUser()` transactions. One token per member
 * and connector, whichever team's run refreshes it; a refresh rejected for good deletes it for
 * every team (audited in the Site log).
 */
export function siteGrantStore(db: KaijuDb, subject: Subject): GrantStore {
  const { userId, connectorId } = subject;
  const own = (fn: (tx: KaijuTx) => Promise<boolean>) =>
    withUser(db, userId, async (tx) => {
      await tx.execute(WRITE_LOCK_TIMEOUT);
      return fn(tx);
    });
  return {
    subject,
    // Shared by every team: one refresh per Site credential in this process.
    key: `site:${userId}:${connectorId}`,
    context: siteCredentialContext(userId, connectorId),
    source: "member_site",
    read: () => readSiteCredential(db, subject),
    takeLease: (stale, owner, leaseMs) =>
      own(async (tx) => {
        const taken = await tx
          .update(memberConnectorCredentials)
          .set({
            refreshLeaseUntil: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
            refreshLeaseOwner: owner,
          })
          .where(
            and(
              ownRow(userId, connectorId),
              eq(memberConnectorCredentials.sealed, stale.sealed),
              leaseFree(),
            ),
          )
          .returning({ id: memberConnectorCredentials.connectorId });
        return taken.length > 0;
      }),
    async releaseLease(owner) {
      await withUser(db, userId, (tx) =>
        tx
          .update(memberConnectorCredentials)
          .set({ refreshLeaseUntil: null, refreshLeaseOwner: null })
          .where(
            and(
              ownRow(userId, connectorId),
              eq(memberConnectorCredentials.refreshLeaseOwner, owner),
            ),
          ),
      );
    },
    writeRefreshed: (stale, owner, next) =>
      own(async (tx) => {
        const saved = await tx
          .update(memberConnectorCredentials)
          .set({
            sealed: next.sealed,
            keyId: Envelope.keyIdOf(next.sealed),
            expiresAt: next.expiresAt,
            refreshLeaseUntil: null,
            refreshLeaseOwner: null,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              ownRow(userId, connectorId),
              eq(memberConnectorCredentials.sealed, stale.sealed),
              eq(memberConnectorCredentials.refreshLeaseOwner, owner),
            ),
          )
          .returning({ id: memberConnectorCredentials.connectorId });
        return saved.length > 0;
      }),
    drop: (stale, reason, owner) =>
      own(async (tx) => {
        const removed = await tx
          .delete(memberConnectorCredentials)
          .where(
            and(
              ownRow(userId, connectorId),
              eq(memberConnectorCredentials.sealed, stale.sealed),
              leaseFree(owner),
            ),
          )
          .returning({ id: memberConnectorCredentials.connectorId });
        if (removed.length === 0) return false;
        await recordAudit(tx, {
          action: "mcp.site_credential.removed",
          actor: SYSTEM_ACTOR,
          target: {
            connectorId,
            name: stale.connectorName,
            userId,
            reason: reason === "rejected" ? "refresh_rejected" : "no_refresh_token",
          },
        });
        return true;
      }),
    auditRefusal: (name, reason) => auditRefusal(db, subject, name, reason),
  };
}
