"use client";

import { listGrants, type ConnectorGrant } from "../../lib/admin/api/team/connector-grants";
import {
  allowsSiteCredentials,
  listTeamConnectors,
  type TeamConnector,
} from "../../lib/admin/api/team/connectors";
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
import {
  Badge,
  EntityPanel,
  ListEmpty,
  ListSection,
  PageHeader,
  RowName,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  useEntityPanel,
} from "../ui/console";
import {
  MemberConnectorCredentials,
  appliesHere,
  hasWorkspaceCredential,
  scopeStatus,
} from "./member-connector-card";

interface Loaded {
  readonly connectors: readonly TeamConnector[];
  readonly grants: readonly ConnectorGrant[];
  readonly site: readonly SiteCredential[];
}

/** The list's heading (focus target when the panel's opener is gone). */
const HEADING = "my-connectors-list";

/** The connectors that act as the member: enabled, active, with a key or a sign-in. */
function needingYou(connectors: readonly TeamConnector[]): readonly TeamConnector[] {
  return connectors.filter(
    (c) =>
      c.enabled && c.status === "active" && (c.authKind === "api_key" || c.authKind === "oauth"),
  );
}

/** A connector whose key the site admins set for everyone (KOBE-303): nothing to enter. */
const provided = (c: TeamConnector) => c.credentialSource === "site" && c.authKind === "api_key";

/**
 * A member's own credentials for the team's enabled connectors (spec D27: no shared team
 * credentials; `/v1/connector-grants`): API keys (KOBE-108; sent once and never shown again, only
 * a masked hint comes back) and OAuth sign-ins (KOBE-835: Connect, Reconnect, Disconnect; the
 * callback's result is shown once). OAuth connectors are listed even before they have tools, so a
 * member (or a site admin) can connect first. KOBE-934: a `member`-mode connector also takes the
 * member's Site credential ("For all Workspaces", `/v1/site-credentials`). KOBE-999 (LP-6): a list
 * with each scope's status; a connector's name opens its key and sign-in forms in a side panel.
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
  const panel = useEntityPanel<string>();
  const data = state.status === "ready" ? state.data : null;
  const listed = data ? needingYou(data.connectors) : null;
  const credentialsOf = (c: TeamConnector, loaded: Loaded) => ({
    grant: loaded.grants.find((g) => g.connectorId === c.id) ?? null,
    site: loaded.site.find((s) => s.connectorId === c.id && s.kind === c.authKind) ?? null,
  });
  // The open connector as the list has it now (a save reloads the list).
  const openId = panel.view && panel.view.mode !== "create" ? panel.view.item : null;
  const open = data?.connectors.find((c) => c.id === openId) ?? null;

  return (
    <>
      <PageHeader
        title="My connectors"
        description="Some connectors act as you: connect your own account (OAuth) or add your own API key, once for all your Workspaces or for this Workspace only. Kaiju stores it encrypted, uses it only for your runs, and never shows it again."
      />
      {/* While the panel is open its forms show the outcome; the page shows it otherwise. */}
      {!panel.open && <MutationStatus error={mutation.error} notice={mutation.notice} />}
      {/* One notice, shown once the list has loaded so its text (the name) never changes after it
          is announced. */}
      {returned !== null && state.status !== "loading" ? (
        <OauthReturnNotice
          result={returned}
          name={data?.connectors.find((c) => c.id === returned.connectorId)?.name}
        />
      ) : null}
      <ListSection id={HEADING} title="Connectors" count={listed ? listed.length : null}>
        <ResourceView state={state} label="connectors">
          {(loaded: Loaded) => {
            const needYou = needingYou(loaded.connectors);
            if (needYou.length === 0) {
              return (
                <ListEmpty title="No connector in this workspace needs your own account or key." />
              );
            }
            return (
              <Table caption="Connectors that act as you" hideCaption>
                <TableHead>
                  <TableRow>
                    <TableHeader>Connector</TableHeader>
                    <TableHeader>For all Workspaces</TableHeader>
                    <TableHeader>This Workspace</TableHeader>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {needYou.map((c) => (
                    <ConnectorRow
                      key={c.id}
                      connector={c}
                      {...credentialsOf(c, loaded)}
                      onOpen={(opener) => {
                        mutation.clear();
                        panel.details(c.id, opener);
                      }}
                    />
                  ))}
                </TableBody>
              </Table>
            );
          }}
        </ResourceView>
      </ListSection>
      <EntityPanel
        open={panel.open && open !== null}
        onOpenChange={(next) => {
          // The outcome was shown in the panel: the page doesn't repeat it.
          if (!next) mutation.clear();
          panel.onOpenChange(next);
        }}
        returnFocus={panel.returnFocus}
        initialFocus="title"
        title={open?.name ?? ""}
        description={
          open && !provided(open)
            ? open.authKind === "oauth"
              ? "Your sign-in with your own account at the service."
              : "Your own API key: sent once, never shown again."
            : undefined
        }
      >
        {open && data && (
          <>
            <MutationStatus error={mutation.error} notice={mutation.notice} />
            {provided(open) ? (
              <ProvidedDetails connector={open} />
            ) : (
              <MemberConnectorCredentials
                teamId={teamId}
                connector={open}
                {...credentialsOf(open, data)}
                mutation={mutation}
                onChanged={reload}
              />
            )}
          </>
        )}
      </EntityPanel>
      <MyGitConnections teamId={teamId} />
    </>
  );
}

/** One connector in the list: its name (opens the panel) and each scope's status (LP-6). */
function ConnectorRow({
  connector: c,
  grant,
  site,
  onOpen,
}: {
  readonly connector: TeamConnector;
  readonly grant: ConnectorGrant | null;
  readonly site: SiteCredential | null;
  readonly onOpen: (opener: HTMLElement) => void;
}) {
  const name = (
    <TableRowHeader>
      <RowName onClick={(e) => onOpen(e.currentTarget)}>{c.name}</RowName>
    </TableRowHeader>
  );
  if (provided(c)) {
    return (
      <TableRow>
        {name}
        <TableCell colSpan={2}>
          {c.siteKeyReady ? (
            <Badge tone="done">Provided by your organization</Badge>
          ) : (
            <Badge tone="attention">Not set by your organization yet</Badge>
          )}
        </TableCell>
      </TableRow>
    );
  }
  const hasWorkspace = hasWorkspaceCredential(c, grant);
  const here = scopeStatus(c.authKind, grant);
  const applies = hasWorkspace ? null : appliesHere(false, site !== null, allowsSiteCredentials(c));
  const everywhere = c.credentialSource === "member" ? scopeStatus(c.authKind, site) : null;
  return (
    <TableRow>
      {name}
      <TableCell>
        {everywhere ? (
          <Badge tone={everywhere.tone}>{everywhere.text}</Badge>
        ) : (
          <span className="text-sm text-console-muted">Not offered</span>
        )}
      </TableCell>
      <TableCell>
        <Badge tone={here.tone}>{here.text}</Badge>
        {applies && <div className="mt-1 text-sm text-console-muted">{applies}</div>}
      </TableCell>
    </TableRow>
  );
}

/** A connector whose key the site admins set for everyone (KOBE-303): nothing to do here. */
function ProvidedDetails({ connector: c }: { readonly connector: TeamConnector }) {
  return (
    <p className="m-0 text-sm text-console-muted">
      {c.siteKeyReady
        ? "Provided by your organization: you need no key of your own."
        : "Your organization provides the key but has not set it yet: ask a site admin. You need no key of your own."}
    </p>
  );
}
