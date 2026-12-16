"use client";

import type { ReactNode } from "react";
import {
  removeGrant,
  saveGrant,
  startOauthConnect,
  type ConnectorGrant,
} from "../../lib/admin/api/team/connector-grants";
import { allowsSiteCredentials, type TeamConnector } from "../../lib/admin/api/team/connectors";
import {
  removeSiteCredential,
  saveSiteCredential,
  startSiteOauth,
  type SiteCredential,
} from "../../lib/admin/api/team/site-credentials";
import type { Mutation } from "../admin/use-resource";
import type { BadgeTone } from "../ui/console";
import { KeyForm, OauthRow } from "./credential-rows";
import { oauthStateOf } from "./oauth-sign-in";
import { PromoteButton } from "./promote-button";

const ALL = " for all Workspaces";

/** Which credential a run in this Workspace uses (spec §4), as the Workspace row says it. */
export function appliesHere(hasWorkspace: boolean, hasSite: boolean, switchOn: boolean) {
  if (hasWorkspace) {
    return hasSite
      ? "Your Workspace credential is used here (it overrides your Site credential)."
      : null;
  }
  if (!switchOn) return "This Workspace needs its own credential.";
  return hasSite ? "Using your Site credential." : null;
}

/** A scope's credential as the My connectors list says it (KOBE-999, LP-6). */
export interface ScopeStatus {
  readonly text: string;
  readonly tone: BadgeTone;
}

export function scopeStatus(
  authKind: TeamConnector["authKind"],
  credential: ConnectorGrant | SiteCredential | null,
): ScopeStatus {
  if (authKind === "oauth") {
    const state = oauthStateOf(credential);
    if (state === "connected" && credential?.moreAccess === true) {
      return { text: "More permissions needed", tone: "attention" };
    }
    if (state === "connected") return { text: "Signed in", tone: "done" };
    if (state === "expired") return { text: "Sign-in needed", tone: "attention" };
    return { text: "Not set", tone: "neutral" };
  }
  return credential ? { text: "Key set", tone: "done" } : { text: "Not set", tone: "neutral" };
}

/** Whether this Workspace has the member's own credential for `c` (an OAuth grant must work). */
export function hasWorkspaceCredential(c: TeamConnector, grant: ConnectorGrant | null): boolean {
  return c.authKind === "oauth" ? oauthStateOf(grant) !== "not_connected" : grant !== null;
}

/**
 * A connector's credentials in My connectors' side panel (KOBE-934; KOBE-999 moved them from a
 * card into the panel): the member's Site credential ("For all Workspaces", `member` mode only)
 * above their credential for this Workspace, with a line saying which one applies here, and "Use
 * this for all Workspaces" next to a Workspace credential while there is no Site one.
 */
export function MemberConnectorCredentials({
  teamId,
  connector: c,
  grant,
  site,
  mutation,
  onChanged,
}: {
  readonly teamId: string;
  readonly connector: TeamConnector;
  readonly grant: ConnectorGrant | null;
  /** The member's Site credential for this connector, of its auth kind; null when none. */
  readonly site: SiteCredential | null;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const oauth = c.authKind === "oauth";
  // Site credentials exist only for connectors in `member` mode (spec §2.1).
  const siteMode = c.credentialSource === "member";
  const hasWorkspace = hasWorkspaceCredential(c, grant);
  const applies = appliesHere(hasWorkspace, site !== null, allowsSiteCredentials(c));
  const common = { mutation, onChanged };

  return (
    <div data-slot="member-connector-credentials">
      {siteMode ? (
        <Row title="For all Workspaces" name={c.name}>
          <p className="m-0 mb-2 text-sm text-console-muted">
            Used in every Workspace that enables {c.name}, unless it has its own credential for you.
          </p>
          {oauth ? (
            <OauthRow
              {...common}
              credential={site}
              start={() => startSiteOauth(teamId, c.id)}
              remove={() => removeSiteCredential(teamId, c.id)}
              texts={{
                state: {
                  not_connected: "Not signed in",
                  connected: "Signed in",
                  expired: "Sign-in expired, sign in again",
                },
                notConnected: "Sign in once with your own account at the service (OAuth).",
                expired: "Kaiju cannot renew this sign-in by itself. Sign in again to use it.",
                since: "First signed in",
                connect: { text: "Sign in", sr: ` to ${c.name}${ALL}` },
                reconnect: { text: "Sign in again", sr: ` to ${c.name}${ALL}` },
                remove: { text: "Remove", sr: ` sign-in to ${c.name}${ALL}` },
                removed: `Removed your sign-in to ${c.name} from all Workspaces.`,
                confirm: {
                  title: `Remove your sign-in to ${c.name} in all Workspaces?`,
                  description:
                    "Kaiju deletes it. Workspaces without their own sign-in for you can't use the connector until you sign in again.",
                  confirmLabel: "Remove sign-in",
                },
              }}
            />
          ) : (
            <KeyForm
              {...common}
              current={site}
              save={(key) => saveSiteCredential(teamId, c.id, key)}
              remove={() => removeSiteCredential(teamId, c.id)}
              texts={{
                empty: "No key set",
                field: "API key for all Workspaces",
                form: `Key for ${c.name} in all Workspaces`,
                add: { text: "Set key", sr: ALL },
                replace: { text: "Replace key", sr: ALL },
                remove: { text: "Remove key", sr: ALL },
                saved: (replaced) =>
                  replaced ? "Key replaced for all Workspaces." : "Key set for all Workspaces.",
                removed: "Key removed from all Workspaces.",
                confirm: {
                  title: `Remove your key for ${c.name} in all Workspaces?`,
                  description:
                    "Workspaces without their own key for you can't use the connector until you set one again.",
                  confirmLabel: "Remove key",
                },
              }}
            />
          )}
        </Row>
      ) : null}
      <Row title="This Workspace" name={c.name}>
        {applies !== null ? <p className="m-0 mb-2 text-sm font-medium">{applies}</p> : null}
        {oauth ? (
          <OauthRow
            {...common}
            credential={grant}
            start={() => startOauthConnect(teamId, c.id)}
            remove={() => removeGrant(teamId, c.id)}
            texts={{
              state: {
                not_connected: "Not connected",
                connected: "Connected",
                expired: "Sign-in expired, reconnect",
              },
              notConnected: "Sign in with your own account at the service (OAuth). No key to copy.",
              expired:
                "Kaiju cannot renew this sign-in by itself. Reconnect to use the connector again.",
              since: "First connected",
              connect: { text: "Connect", sr: ` ${c.name}` },
              reconnect: { text: "Reconnect", sr: ` ${c.name}` },
              remove: { text: "Disconnect", sr: ` ${c.name}` },
              removed: `Disconnected from ${c.name}.`,
              confirm: {
                title: `Disconnect your account from ${c.name}?`,
                description:
                  "Kaiju deletes your sign-in for it in this Workspace. Your runs can't use it here until you connect again, unless your sign-in for all Workspaces applies.",
                confirmLabel: "Disconnect",
              },
            }}
          />
        ) : (
          <KeyForm
            {...common}
            current={grant}
            save={(key) => saveGrant(teamId, c.id, key)}
            remove={() => removeGrant(teamId, c.id)}
            texts={{
              empty: "No key added",
              field: "API key",
              form: `Key for ${c.name}`,
              add: { text: "Add key", sr: "" },
              replace: { text: "Replace key", sr: "" },
              remove: { text: "Remove key", sr: "" },
              saved: (replaced) => (replaced ? "Key replaced." : "Key added."),
              removed: "Key removed.",
              confirm: {
                title: `Remove your key for ${c.name}?`,
                description:
                  "Your runs can't use it in this Workspace until you add one, unless your key for all Workspaces applies.",
                confirmLabel: "Remove key",
              },
            }}
          />
        )}
        {siteMode && hasWorkspace && site === null ? (
          <PromoteButton teamId={teamId} connector={c} {...common} />
        ) : null}
      </Row>
    </div>
  );
}

function Row({
  title,
  name,
  children,
}: {
  readonly title: string;
  readonly name: string;
  readonly children: ReactNode;
}) {
  return (
    <section aria-label={`${title}: ${name}`} className="mt-5 first-of-type:mt-0">
      <h3 className="m-0 mb-1 text-base font-semibold">{title}</h3>
      {children}
    </section>
  );
}
