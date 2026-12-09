"use client";

import { listGrants, type ConnectorGrant } from "../../lib/admin/api/team/connector-grants";
import { listTeamConnectors, type TeamConnector } from "../../lib/admin/api/team/connectors";
import {
  listSiteCredentials,
  type SiteCredential,
} from "../../lib/admin/api/team/site-credentials";
import { useTeamAccess } from "../admin/console-context";
import { MyGitConnections } from "../admin/team/git/member-view";
import { MutationStatus } from "../admin/error-notice";
import { OauthReturnNotice, useOauthReturn } from "../admin/oauth-return";
import { ResourceView } from "../admin/parts";
import { useMutation, useResource } from "../admin/use-resource";
import { Card, EmptyState, PageHeader } from "../ui/console";
import { MemberConnectorCard } from "./member-connector-card";

interface Loaded {
  readonly connectors: readonly TeamConnector[];
  readonly grants: readonly ConnectorGrant[];
  readonly site: readonly SiteCredential[];
}

/**
 * A member's own credentials for the team's enabled connectors (spec D27: no shared team
 * credentials; `/v1/connector-grants`): API keys (KOBE-108; sent once and never shown again, only
 * a masked hint comes back) and OAuth sign-ins (KOBE-835: Connect, Reconnect, Disconnect; the
 * callback's result is shown once). OAuth connectors are listed even before they have tools, so a
 * member (or a site admin) can connect first. KOBE-934: a `member`-mode connector also takes the
 * member's Site credential ("For all Workspaces", `/v1/site-credentials`).
 */
export function MyConnectorsPage() {
  const teamId = useTeamAccess().team.id;
  const { state, reload } = useResource(async () => {
    const [connectors, grants, site] = await Promise.all([
      listTeamConnectors(teamId),
      listGrants(teamId),
      listSiteCredentials(teamId),
    ]);
    if (!connectors.ok) return connectors;
    if (!grants.ok) return grants;
    if (!site.ok) return site;
    return {
      ...connectors,
      data: { connectors: connectors.data, grants: grants.data, site: site.data },
    };
  });
  const mutation = useMutation();
  const returned = useOauthReturn();

  return (
    <>
      <PageHeader
        title="My connectors"
        description="Some connectors act as you: connect your own account (OAuth) or add your own API key, once for all your Workspaces or for this Workspace only. Kaiju stores it encrypted, uses it only for your runs, and never shows it again."
      />
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      {/* One notice, shown once the list has loaded so its text (the name) never changes after it
          is announced. */}
      {returned !== null && state.status !== "loading" ? (
        <OauthReturnNotice
          result={returned}
          name={
            state.status === "ready"
              ? state.data.connectors.find((c) => c.id === returned.connectorId)?.name
              : undefined
          }
        />
      ) : null}
      <ResourceView state={state} label="connectors">
        {(data: Loaded) => {
          const needYou = data.connectors.filter(
            (c) =>
              c.enabled &&
              c.status === "active" &&
              (c.authKind === "api_key" || c.authKind === "oauth"),
          );
          if (needYou.length === 0) {
            return (
              <EmptyState title="No connector in this workspace needs your own account or key." />
            );
          }
          return (
            <div className="flex flex-col gap-3">
              {needYou.map((c) =>
                c.credentialSource === "site" && c.authKind === "api_key" ? (
                  <ProvidedCard key={c.id} connector={c} />
                ) : (
                  <MemberConnectorCard
                    key={c.id}
                    teamId={teamId}
                    connector={c}
                    grant={data.grants.find((g) => g.connectorId === c.id) ?? null}
                    site={
                      data.site.find((s) => s.connectorId === c.id && s.kind === c.authKind) ?? null
                    }
                    mutation={mutation}
                    onChanged={reload}
                  />
                ),
              )}
            </div>
          );
        }}
      </ResourceView>
      <MyGitConnections teamId={teamId} />
    </>
  );
}

/** A connector whose key the site admins set for everyone (KOBE-303): nothing to do here. */
function ProvidedCard({ connector: c }: { readonly connector: TeamConnector }) {
  return (
    <Card role="article" aria-label={c.name} title={c.name} level={2}>
      <p className="m-0 text-sm text-console-muted">
        {c.siteKeyReady
          ? "Provided by your organization: you need no key of your own."
          : "Your organization provides the key but has not set it yet: ask a site admin. You need no key of your own."}
      </p>
    </Card>
  );
}
