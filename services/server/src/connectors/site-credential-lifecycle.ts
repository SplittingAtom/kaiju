import {
  and,
  asc,
  connectors,
  gt,
  inArray,
  isNotNull,
  sql,
  users,
  withUser,
  SYSTEM_ACTOR,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { Logger } from "pino";
import { recordAudit } from "../audit/record.js";
import { logger } from "../logger.js";
import { deleteOwnRows } from "./site-credential-store.js";

/**
 * Lifecycle of members' Site credentials (KOBE-934 decision 4): deleted when the account is
 * deactivated (or deprovisioned), on reactivation (anything a failed step left), and when the
 * connector changes in a way no credential may survive (URL, auth kind, mode, removal). Leaving or
 * being removed from a Workspace does not delete them. Each deletion runs in that member's own
 * `withUser()` transaction and is audited in the Site log (actor: system) without the secret.
 */
export type SiteRemovalReason =
  "deactivated" | "deprovisioned" | "reactivated" | "connector_changed";

async function namesOf(
  db: KaijuDb | KaijuTx,
  ids: readonly string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: connectors.id, name: connectors.name })
    .from(connectors)
    .where(inArray(connectors.id, [...ids]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Deletes the member's Site credentials (all, or one connector's), audited; returns how many. */
async function deleteForUser(
  db: KaijuDb,
  userId: string,
  reason: SiteRemovalReason,
  connectorId?: string,
  names?: ReadonlyMap<string, string>,
): Promise<number> {
  return withUser(db, userId, async (tx) => {
    const removed = await deleteOwnRows(tx, userId, connectorId);
    if (removed.length === 0) return 0;
    const known = names ?? (await namesOf(tx, removed));
    for (const id of removed) {
      await recordAudit(tx, {
        action: "mcp.site_credential.removed",
        actor: SYSTEM_ACTOR,
        target: { connectorId: id, name: known.get(id) ?? "unknown", userId, reason },
      });
    }
    return removed.length;
  });
}

/** Deactivation, deprovisioning or reactivation of the account (a lifecycle hook). */
export function deleteUserSiteCredentials(
  db: KaijuDb,
  userId: string,
  reason: Exclude<SiteRemovalReason, "connector_changed">,
): Promise<number> {
  return deleteForUser(db, userId, reason);
}

/** Users visited per page by the sweeps below. */
const PAGE = 500;

/** Ids of users matching `where`, a page at a time after `after`. */
async function userPage(
  db: KaijuDb,
  after: string | undefined,
  where?: ReturnType<typeof and>,
): Promise<string[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(after === undefined ? undefined : gt(users.id, after), where))
    .orderBy(asc(users.id))
    .limit(PAGE);
  return rows.map((r) => r.id);
}

/**
 * A connector's URL, auth kind or mode changed, or it was removed: every member's Site credential
 * for it is deleted (a credential issued for one server never reaches another). Rows already stop
 * counting at once (URL binding, kind and mode checks on every read); this removes them, one
 * `withUser()` transaction per member (no query sees two members' rows). A failure for one member
 * is logged and the rest go on; the next change or the member's own removal clears what is left.
 */
export async function dropConnectorSiteCredentials(
  db: KaijuDb,
  connectorId: string,
  name: string,
  log: Pick<Logger, "error"> = logger,
): Promise<number> {
  const names = new Map([[connectorId, name]]);
  let dropped = 0;
  let after: string | undefined;
  for (;;) {
    const page = await userPage(db, after);
    for (const userId of page) {
      try {
        dropped += await deleteForUser(db, userId, "connector_changed", connectorId, names);
      } catch (err) {
        log.error({ err, connector_id: connectorId }, "site credential not dropped for a member");
      }
    }
    if (page.length < PAGE) return dropped;
    after = page.at(-1);
  }
}

/** How far back the backstop sweep looks for deactivated accounts. */
export const DEACTIVATED_SWEEP_DAYS = 30;

/**
 * The backstop (KOBE-934, as KOBE-696's grant sweep): Site credentials of accounts deactivated in
 * the last {@link DEACTIVATED_SWEEP_DAYS} days are deleted (a hook that failed is caught by the
 * next offboarding sweep). The deactivation is re-checked inside each member's transaction, so a
 * reactivated member keeps a credential they set since.
 */
export async function sweepDeactivatedSiteCredentials(
  db: KaijuDb,
  options: { readonly log?: Pick<Logger, "error"> } = {},
): Promise<number> {
  const recent = and(
    isNotNull(users.deactivatedAt),
    gt(users.deactivatedAt, sql`now() - make_interval(days => ${DEACTIVATED_SWEEP_DAYS})`),
  );
  let deleted = 0;
  let after: string | undefined;
  for (;;) {
    const page = await userPage(db, after, recent);
    for (const userId of page) {
      try {
        deleted += await withUser(db, userId, async (tx) => {
          const [account] = await tx
            .select({ deactivatedAt: users.deactivatedAt, via: users.deactivatedVia })
            .from(users)
            .where(sql`${users.id} = ${userId}`);
          if (!account?.deactivatedAt) return 0;
          const removed = await deleteOwnRows(tx, userId);
          const names = await namesOf(tx, removed);
          const reason = account.via?.startsWith("scim:") ? "deprovisioned" : "deactivated";
          for (const id of removed) {
            await recordAudit(tx, {
              action: "mcp.site_credential.removed",
              actor: SYSTEM_ACTOR,
              target: { connectorId: id, name: names.get(id) ?? "unknown", userId, reason },
            });
          }
          return removed.length;
        });
      } catch (err) {
        (options.log ?? logger).error({ err }, "deactivated member's site credentials not deleted");
      }
    }
    if (page.length < PAGE) return deleted;
    after = page.at(-1);
  }
}
