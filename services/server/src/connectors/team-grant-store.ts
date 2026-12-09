import {
  and,
  connectorGrants,
  eq,
  isNull,
  lt,
  or,
  sql,
  withTeam,
  Envelope,
  SYSTEM_ACTOR,
  type KaijuDb,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import {
  auditRefusal,
  grantContext,
  grantKey,
  readGrant,
  type GrantStore,
  type Subject,
} from "./grant-read.js";

/** A write under a lease waits at most this long for a row lock (KOBE-778). */
export const WRITE_LOCK_TIMEOUT = sql`SET LOCAL lock_timeout = '2s'`;

/** No live lease, or `owner`'s own: what a drop or a lease take requires. */
const leaseFree = (owner?: string) =>
  or(
    isNull(connectorGrants.refreshLeaseUntil),
    lt(connectorGrants.refreshLeaseUntil, sql`now()`),
    ...(owner === undefined ? [] : [eq(connectorGrants.refreshLeaseOwner, owner)]),
  );

/**
 * A member's grant in one team (`connector_grants`, KOBE-108/109): every read and write in a
 * `withTeam()` transaction of that team, the lease of KOBE-778 on the row.
 */
export function teamGrantStore(db: KaijuDb, subject: Subject): GrantStore {
  return {
    subject,
    key: `${subject.teamId}:${subject.userId}:${subject.connectorId}`,
    context: grantContext(subject.teamId, subject.userId, subject.connectorId),
    source: "member",
    read: () => readGrant(db, subject),
    async takeLease(stale, owner, leaseMs) {
      const taken = await withTeam(db, subject.teamId, async (tx) => {
        await tx.execute(WRITE_LOCK_TIMEOUT);
        return tx
          .update(connectorGrants)
          .set({
            refreshLeaseUntil: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
            refreshLeaseOwner: owner,
          })
          .where(and(grantKey(subject), eq(connectorGrants.sealed, stale.sealed), leaseFree()))
          .returning({ id: connectorGrants.connectorId });
      });
      return taken.length > 0;
    },
    async releaseLease(owner) {
      await withTeam(db, subject.teamId, (tx) =>
        tx
          .update(connectorGrants)
          .set({ refreshLeaseUntil: null, refreshLeaseOwner: null })
          .where(and(grantKey(subject), eq(connectorGrants.refreshLeaseOwner, owner))),
      );
    },
    async writeRefreshed(stale, owner, next) {
      const saved = await withTeam(db, subject.teamId, async (tx) => {
        await tx.execute(WRITE_LOCK_TIMEOUT);
        return tx
          .update(connectorGrants)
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
              grantKey(subject),
              eq(connectorGrants.sealed, stale.sealed),
              eq(connectorGrants.refreshLeaseOwner, owner),
            ),
          )
          .returning({ id: connectorGrants.connectorId });
      });
      return saved.length > 0;
    },
    drop(stale, reason, owner) {
      return withTeam(db, subject.teamId, async (tx) => {
        await tx.execute(WRITE_LOCK_TIMEOUT);
        const removed = await tx
          .delete(connectorGrants)
          .where(and(grantKey(subject), eq(connectorGrants.sealed, stale.sealed), leaseFree(owner)))
          .returning({ id: connectorGrants.connectorId });
        if (removed.length === 0) return false;
        await recordAudit(tx, {
          action: "mcp.grant.refresh_failed",
          actor: SYSTEM_ACTOR,
          teamId: subject.teamId,
          target: { connectorId: subject.connectorId, name: stale.connectorName, reason },
        });
        return true;
      });
    },
    auditRefusal: (name, reason) => auditRefusal(db, subject, name, reason),
  };
}
