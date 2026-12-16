import {
  and,
  connectorGrants,
  connectors,
  eq,
  isNull,
  listMemberships,
  memberConnectorCredentials,
  sql,
  withTeam,
  withUser,
  Envelope,
  type ConnectorGrantKind,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { enabledConnector, grantContext, type Subject } from "./grant-read.js";
import { maskHint } from "./mask.js";
import { parseOauthBundle } from "./oauth/bundle.js";
import { sameUrl } from "./oauth/discovery.js";
import type { PreviousGrant } from "./oauth/client.js";
import { siteCredentialContext } from "./site-credential-store.js";
import { mergeStepUp, previousOf } from "./step-up-scope.js";
import { urlSha256 } from "./site-key.js";

/**
 * A member's own Site credentials (KOBE-934, docs/specs/site-member-credentials.md): set, replace,
 * remove and promote, always for the signed-in member only (`userId` from the session). The secret
 * is sealed before it reaches Postgres and never returned: callers get {@link SiteCredentialSummary}.
 * Set, replace and remove are audited in the Site log without the key or its hint.
 */

/** Who and what: the signed-in member and a connector. */
export interface SiteSubject {
  readonly userId: string;
  readonly connectorId: string;
}

export interface SiteCredentialSummary {
  readonly connectorId: string;
  readonly hint: string;
  readonly kind: ConnectorGrantKind;
  readonly expiresAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

const summaryColumns = {
  connectorId: memberConnectorCredentials.connectorId,
  hint: memberConnectorCredentials.hint,
  kind: memberConnectorCredentials.kind,
  expiresAt: memberConnectorCredentials.expiresAt,
  createdAt: memberConnectorCredentials.createdAt,
  updatedAt: memberConnectorCredentials.updatedAt,
};

/**
 * The member's Site credentials (masked) plus, for OAuth ones, whether Kaiju renews them by itself
 * (a refresh token is held and `canRefresh`). Only that one fact is read from a sealed bundle.
 */
export async function listSiteCredentials(
  db: KaijuDb,
  envelope: Envelope | undefined,
  userId: string,
  canRefresh: boolean,
): Promise<
  (SiteCredentialSummary & { readonly refreshable: boolean; readonly moreAccess: boolean })[]
> {
  const rows = await withUser(db, userId, (tx) =>
    tx
      .select({
        ...summaryColumns,
        sealed: memberConnectorCredentials.sealed,
        stepUpScope: memberConnectorCredentials.stepUpScope,
      })
      .from(memberConnectorCredentials)
      .where(eq(memberConnectorCredentials.userId, userId)),
  );
  return rows.map(({ sealed, stepUpScope, ...summary }) => ({
    ...summary,
    refreshable:
      canRefresh &&
      summary.kind === "oauth" &&
      envelope !== undefined &&
      hasRefreshToken(envelope, userId, summary.connectorId, sealed),
    // KOBE-1014: a tool call needed permissions this sign-in lacks; signing in again asks for them.
    moreAccess: summary.kind === "oauth" && stepUpScope !== null,
  }));
}

function hasRefreshToken(
  envelope: Envelope,
  userId: string,
  connectorId: string,
  sealed: string,
): boolean {
  try {
    const plaintext = envelope.openString(sealed, siteCredentialContext(userId, connectorId));
    return parseOauthBundle(plaintext).refresh_token !== undefined;
  } catch {
    return false;
  }
}

/** A connector a member may hold a Site credential for, as it is now. */
interface SiteConnector {
  readonly name: string;
  readonly url: string;
  readonly authKind: "api_key" | "oauth" | "none";
}

/**
 * The connector, if the member may hold a Site credential for it: registered, active, not removed,
 * in `member` mode, and enabled in at least one of the member's Workspaces (members never see the
 * rest of the registry). `provided_by_site` for a `site`-mode connector.
 */
export async function siteConnectorFor(
  db: KaijuDb,
  subject: SiteSubject,
): Promise<SiteConnector | "not_available" | "provided_by_site"> {
  const [row] = await db
    .select({
      name: connectors.name,
      url: connectors.url,
      authKind: connectors.authKind,
      credentialSource: connectors.credentialSource,
      status: connectors.status,
    })
    .from(connectors)
    .where(and(eq(connectors.id, subject.connectorId), isNull(connectors.deletedAt)));
  if (!row || row.status !== "active") return "not_available";
  for (const team of await listMemberships(db, subject.userId)) {
    const enabled = await withTeam(db, team.teamId, (tx) =>
      enabledConnector(tx, { teamId: team.teamId, ...subject }),
    );
    if (enabled) {
      return row.credentialSource === "site"
        ? "provided_by_site"
        : { name: row.name, url: row.url, authKind: row.authKind };
    }
  }
  return "not_available";
}

/** What a stored Site credential is made of, before sealing. */
export interface SiteMaterial {
  readonly kind: ConnectorGrantKind;
  readonly plaintext: string;
  readonly hint: string;
  readonly expiresAt?: Date | undefined;
  /** OAuth: the resource the tokens were issued for; refused unless it is the connector's URL. */
  readonly resource?: string | undefined;
}

export type SiteFailure = "not_available" | "not_api_key" | "provided_by_site";

export type SitePutOutcome =
  | { readonly ok: true; readonly replaced: boolean; readonly credential: SiteCredentialSummary }
  | { readonly ok: false; readonly failure: SiteFailure | "exists" };

/**
 * Seals and upserts the member's Site credential (KOBE-934), bound to user + connector and to the
 * connector's current URL. `reason: promoted` when copied from a Workspace grant.
 */
export async function storeSiteCredential(
  db: KaijuDb,
  envelope: Envelope,
  subject: SiteSubject,
  material: SiteMaterial,
  reason?: "promoted",
): Promise<SitePutOutcome> {
  const connector = await siteConnectorFor(db, subject);
  if (typeof connector === "string") return { ok: false, failure: connector };
  if (connector.authKind !== material.kind) return { ok: false, failure: "not_api_key" };
  if (material.resource !== undefined && !sameUrl(material.resource, connector.url)) {
    return { ok: false, failure: "not_available" };
  }
  const sealed = envelope.seal(
    material.plaintext,
    siteCredentialContext(subject.userId, subject.connectorId),
  );
  const values = {
    userId: subject.userId,
    connectorId: subject.connectorId,
    kind: material.kind,
    sealed,
    keyId: Envelope.keyIdOf(sealed),
    hint: material.hint,
    urlSha256: urlSha256(connector.url),
    expiresAt: material.expiresAt ?? null,
  };
  return withUser(db, subject.userId, async (tx): Promise<SitePutOutcome> => {
    if (reason === "promoted") {
      // One statement (review of #891): a promote never replaces a Site credential, so two at
      // once store one and the other is refused, each audited only if it stored.
      const [added] = await tx
        .insert(memberConnectorCredentials)
        .values(values)
        .onConflictDoNothing()
        .returning(summaryColumns);
      if (!added) return { ok: false, failure: "exists" };
      await recordAudit(tx, {
        action: "mcp.site_credential.added",
        target: {
          connectorId: subject.connectorId,
          name: connector.name,
          kind: material.kind,
          reason,
        },
      });
      return { ok: true, replaced: false, credential: added };
    }
    const [existing] = await tx
      .select({ connectorId: memberConnectorCredentials.connectorId })
      .from(memberConnectorCredentials)
      .where(ownRow(subject))
      .for("update");
    const [credential] = await tx
      .insert(memberConnectorCredentials)
      .values(values)
      .onConflictDoUpdate({
        target: [memberConnectorCredentials.userId, memberConnectorCredentials.connectorId],
        set: {
          kind: values.kind,
          sealed: values.sealed,
          keyId: values.keyId,
          hint: values.hint,
          urlSha256: values.urlSha256,
          expiresAt: values.expiresAt,
          // A new sign-in asked for any step-up scopes (KOBE-1014).
          stepUpScope: null,
          // A new credential voids any refresh lease on the old one (KOBE-778).
          refreshLeaseUntil: null,
          refreshLeaseOwner: null,
          updatedAt: sql`now()`,
        },
      })
      .returning(summaryColumns);
    if (!credential) throw new Error("site credential upsert returned nothing");
    const replaced = existing !== undefined;
    await recordAudit(tx, {
      action: replaced ? "mcp.site_credential.replaced" : "mcp.site_credential.added",
      target: {
        connectorId: subject.connectorId,
        name: connector.name,
        kind: material.kind,
      },
    });
    return { ok: true, replaced, credential };
  });
}

const ownRow = (s: SiteSubject) =>
  and(
    eq(memberConnectorCredentials.userId, s.userId),
    eq(memberConnectorCredentials.connectorId, s.connectorId),
  );

/** The scopes and issuer of the member's Site OAuth sign-in, if they hold one (KOBE-1014). */
export async function sitePreviousGrant(
  db: KaijuDb,
  envelope: Envelope,
  subject: SiteSubject,
): Promise<PreviousGrant | undefined> {
  const [row] = await withUser(db, subject.userId, (tx) =>
    tx
      .select({
        sealed: memberConnectorCredentials.sealed,
        kind: memberConnectorCredentials.kind,
        stepUpScope: memberConnectorCredentials.stepUpScope,
      })
      .from(memberConnectorCredentials)
      .where(ownRow(subject)),
  );
  if (!row || row.kind !== "oauth") return undefined;
  return previousOf(
    () =>
      envelope.openString(row.sealed, siteCredentialContext(subject.userId, subject.connectorId)),
    row.stepUpScope,
  );
}

/** Records a step-up challenge on the member's Site OAuth sign-in (KOBE-1014); false if none. */
export function recordSiteStepUp(
  db: KaijuDb,
  subject: SiteSubject,
  scope: string,
): Promise<boolean> {
  return withUser(db, subject.userId, async (tx) => {
    const [row] = await tx
      .select({ stepUpScope: memberConnectorCredentials.stepUpScope })
      .from(memberConnectorCredentials)
      .where(and(ownRow(subject), eq(memberConnectorCredentials.kind, "oauth")))
      .for("update");
    if (!row) return false;
    await tx
      .update(memberConnectorCredentials)
      .set({ stepUpScope: mergeStepUp(row.stepUpScope, scope) })
      .where(ownRow(subject));
    return true;
  });
}

/** Adds or replaces the member's Site API key for a connector. */
export const putSiteCredential = (
  db: KaijuDb,
  envelope: Envelope,
  subject: SiteSubject,
  apiKey: string,
): Promise<SitePutOutcome> =>
  storeSiteCredential(db, envelope, subject, {
    kind: "api_key",
    plaintext: apiKey,
    hint: maskHint(apiKey),
  });

/** Removes the member's own Site credential; false when there was none. */
export function removeSiteCredential(db: KaijuDb, subject: SiteSubject): Promise<boolean> {
  return withUser(db, subject.userId, async (tx) => {
    const removed = await tx
      .delete(memberConnectorCredentials)
      .where(ownRow(subject))
      .returning({ connectorId: memberConnectorCredentials.connectorId });
    if (removed.length === 0) return false;
    await recordAudit(tx, {
      action: "mcp.site_credential.removed",
      target: { connectorId: subject.connectorId, name: await connectorName(tx, subject) },
    });
    return true;
  });
}

async function connectorName(tx: KaijuTx, s: SiteSubject): Promise<string> {
  const [row] = await tx
    .select({ name: connectors.name })
    .from(connectors)
    .where(eq(connectors.id, s.connectorId));
  return row?.name ?? "unknown";
}

export type PromoteOutcome =
  | {
      readonly ok: true;
      readonly credential: SiteCredentialSummary;
      /** OAuth: the Workspace grant was removed (moved, not copied). */
      readonly moved: boolean;
    }
  | { readonly ok: false; readonly failure: SiteFailure | "no_grant" | "exists" };

/**
 * "Use this for all Workspaces" (KOBE-934 decision 7, review of #891): copies the member's own
 * grant in the active team to Site level, re-sealed for user + connector, never replacing a Site
 * credential (`exists`). An API key is copied: the caller then asks the member whether to remove
 * the Workspace copy. An OAuth grant is MOVED (coordinator decision, confirmed by Chris
 * 2026-12-09): one refresh token must not be refreshed under two leases, so the Workspace grant is
 * deleted right after the Site row is stored (a user table and a team table cannot share one
 * transaction: the Site row commits first, then the grant's delete, audited `mcp.grant.removed`
 * with reason `moved_to_site`). The old token's refresh state is not carried over; if the provider
 * then refuses the token, the member signs in again once.
 */
export async function promoteGrant(
  db: KaijuDb,
  envelope: Envelope,
  subject: Subject,
): Promise<PromoteOutcome> {
  const [grant] = await withTeam(db, subject.teamId, (tx) =>
    tx
      .select({
        sealed: connectorGrants.sealed,
        kind: connectorGrants.kind,
        hint: connectorGrants.hint,
        expiresAt: connectorGrants.expiresAt,
      })
      .from(connectorGrants)
      .where(teamGrantKey(subject)),
  );
  if (!grant) return { ok: false, failure: "no_grant" };
  const plaintext = envelope.openString(
    grant.sealed,
    grantContext(subject.teamId, subject.userId, subject.connectorId),
  );
  const stored = await storeSiteCredential(
    db,
    envelope,
    subject,
    {
      kind: grant.kind,
      plaintext,
      hint: grant.hint,
      expiresAt: grant.expiresAt ?? undefined,
      resource: grant.kind === "oauth" ? parseOauthBundle(plaintext).resource : undefined,
    },
    "promoted",
  );
  if (stored.ok) {
    if (grant.kind !== "oauth") return { ok: true, credential: stored.credential, moved: false };
    await removeMovedGrant(db, subject);
    return { ok: true, credential: stored.credential, moved: true };
  }
  // Re-review of #891: an OAuth move whose Workspace delete never happened (the Site row committed
  // first) is finished by running it again: the Site credential exists, so the Workspace grant
  // goes anyway, and one token is never refreshed under two leases.
  if (stored.failure !== "exists" || grant.kind !== "oauth") return stored;
  const [existing] = await withUser(db, subject.userId, (tx) =>
    tx.select(summaryColumns).from(memberConnectorCredentials).where(ownRow(subject)),
  );
  if (!existing) return stored;
  await removeMovedGrant(db, subject);
  return { ok: true, credential: existing, moved: true };
}

/** Deletes the member's grant in the team after its OAuth sign-in moved to Site level (audited). */
async function removeMovedGrant(db: KaijuDb, subject: Subject): Promise<void> {
  await withTeam(db, subject.teamId, async (tx) => {
    const removed = await tx
      .delete(connectorGrants)
      .where(teamGrantKey(subject))
      .returning({ id: connectorGrants.connectorId });
    if (removed.length === 0) return;
    const [row] = await tx
      .select({ name: connectors.name })
      .from(connectors)
      .where(eq(connectors.id, subject.connectorId));
    await recordAudit(tx, {
      action: "mcp.grant.removed",
      teamId: subject.teamId,
      target: {
        connectorId: subject.connectorId,
        name: row?.name ?? "unknown",
        userId: subject.userId,
        reason: "moved_to_site",
      },
    });
  });
}

const teamGrantKey = (s: Subject) =>
  and(
    eq(connectorGrants.teamId, s.teamId),
    eq(connectorGrants.userId, s.userId),
    eq(connectorGrants.connectorId, s.connectorId),
  );
