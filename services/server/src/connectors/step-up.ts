import { and, connectorGrants, eq, withTeam, type Envelope, type KaijuDb } from "@kaiju/db";
import { grantContext, grantKey, type Subject } from "./grant-read.js";
import type { PreviousGrant } from "./oauth/client.js";
import { recordSiteStepUp, sitePreviousGrant } from "./site-credentials.js";
import { mergeStepUp, previousOf } from "./step-up-scope.js";

/**
 * OAuth step-up (KOBE-1014, MCP 2026-07-28): an MCP server that refuses a tool call with 403
 * `insufficient_scope` names the scopes the call needs. The MCP proxy reports them for the
 * credential it used; they are kept on that credential (scope names only, not secret) until the
 * member reconnects, which asks for the union of the grant's scopes and these. Storing a new
 * credential clears them.
 */

/** The scopes and issuer of the member's OAuth grant in this team, if they hold one. */
export async function teamPreviousGrant(
  db: KaijuDb,
  envelope: Envelope,
  subject: Subject,
): Promise<PreviousGrant | undefined> {
  const [row] = await withTeam(db, subject.teamId, (tx) =>
    tx
      .select({
        sealed: connectorGrants.sealed,
        kind: connectorGrants.kind,
        stepUpScope: connectorGrants.stepUpScope,
      })
      .from(connectorGrants)
      .where(grantKey(subject)),
  );
  if (!row || row.kind !== "oauth") return undefined;
  return previousOf(
    () =>
      envelope.openString(
        row.sealed,
        grantContext(subject.teamId, subject.userId, subject.connectorId),
      ),
    row.stepUpScope,
  );
}

/** Where a reconnect looks for the previous grant: the store it writes, then the Site one. */
export async function previousGrant(
  db: KaijuDb,
  envelope: Envelope,
  subject: Subject,
  store: "team" | "site",
): Promise<PreviousGrant | undefined> {
  const site = { userId: subject.userId, connectorId: subject.connectorId };
  if (store === "site") return sitePreviousGrant(db, envelope, site);
  return (
    (await teamPreviousGrant(db, envelope, subject)) ??
    (await sitePreviousGrant(db, envelope, site))
  );
}

/**
 * Records a step-up challenge on the credential the proxy used: the member's grant in the team
 * (`member`) or their Site credential (`member_site`). OAuth credentials only; false when there
 * is none (removed meanwhile).
 */
export async function recordStepUp(
  db: KaijuDb,
  subject: Subject,
  source: "member" | "member_site",
  scope: string,
): Promise<boolean> {
  if (source === "member_site") {
    return recordSiteStepUp(
      db,
      { userId: subject.userId, connectorId: subject.connectorId },
      scope,
    );
  }
  return withTeam(db, subject.teamId, async (tx) => {
    const [row] = await tx
      .select({ stepUpScope: connectorGrants.stepUpScope })
      .from(connectorGrants)
      .where(and(grantKey(subject), eq(connectorGrants.kind, "oauth")))
      .for("update");
    if (!row) return false;
    await tx
      .update(connectorGrants)
      .set({ stepUpScope: mergeStepUp(row.stepUpScope, scope) })
      .where(grantKey(subject));
    return true;
  });
}
