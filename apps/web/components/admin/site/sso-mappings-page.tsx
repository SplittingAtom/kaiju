"use client";

import { Trash2Icon } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { ApiResult } from "../../../lib/api/client";
import {
  createSsoMapping,
  deleteSsoMapping,
  listSsoMappings,
  type SsoMapping,
  type SsoMappings,
} from "../../../lib/admin/api/site/sso-mappings";
import { listSiteTeams, type SiteTeam } from "../../../lib/admin/api/site/teams";
import { roleLabel, type TeamRole } from "../../../lib/teams";
import {
  Button,
  EntityPanel,
  Field,
  IconButton,
  ListEmpty,
  ListSection,
  PageHeader,
  RowActions,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  TextInput,
  eventTrigger,
  useConfirm,
  useEntityPanel,
} from "../../ui/console";
import { ErrorNotice, PageMutationStatus } from "../error-notice";
import { ResourceView } from "../parts";
import { useFocusAfterRemoval } from "../use-focus-after-removal";
import { useMutation, useResource, type Mutation } from "../use-resource";

/** Team roles only, most privileged first: a mapping never grants a site role (SSO6). */
export const MAPPABLE_ROLES: readonly TeamRole[] = ["team_admin", "contributor", "member"];

interface PageData extends SsoMappings {
  readonly teams: readonly SiteTeam[];
}

async function loadPage(): Promise<ApiResult<PageData>> {
  const [mappings, teams] = await Promise.all([listSsoMappings(), listSiteTeams()]);
  if (!mappings.ok) return mappings;
  if (!teams.ok) return teams;
  return { ok: true, status: 200, data: { ...mappings.data, teams: teams.data } };
}

/**
 * Access mappings of the single sign-on providers (KOBE-627, spec sso-oidc-scim §7). Each maps an
 * app role or group the identity provider sends to a team and a team role; the highest role wins
 * per team, and memberships people were invited to are never changed by a mapping. Each provider's
 * mappings come first (KOBE-997); the + by its heading opens Add a mapping in the side panel.
 */
export function SsoMappingsPage() {
  const { state, reload } = useResource(loadPage);
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const panel = useEntityPanel<never>();
  const [addTo, setAddTo] = useState<{ id: string; name: string } | null>(null);
  const [removedFrom, setRemovedFrom] = useState<string | null>(null);
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.mappings.map((m) => m.id) : null,
    `sso-mappings-${removedFrom ?? ""}`,
  );

  function openAdd(provider: { id: string; displayName: string }, trigger: HTMLElement | null) {
    mutation.clear();
    setAddTo({ id: provider.id, name: provider.displayName });
    panel.create(trigger);
  }

  async function remove(
    m: SsoMapping,
    provider: string,
    index: number,
    trigger: HTMLElement | null,
  ) {
    const yes = await confirm(
      {
        title: `Delete the mapping ${m.claimValue} → ${m.teamName}?`,
        description: `People ${provider} manages through it lose that membership at their next sign-in, unless another mapping still grants it.`,
        confirmLabel: "Delete mapping",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => deleteSsoMapping(m.providerId, m.id),
      () => "Mapping deleted.",
    );
    if (done) {
      // Focus goes to the next Delete on the page, or this provider's heading.
      setRemovedFrom(m.providerId);
      focus.removed(m.id, index);
      reload();
    }
  }

  return (
    <>
      <PageHeader
        title="SSO access mappings"
        description={
          <>
            Who may sign in with single sign-on, and with which access: each app role or group the
            identity provider sends gives a team role in one team. Mappings give team roles only,
            never site roles. Memberships a team admin made or took over are never changed. A change
            applies to each person at their next sign-in.
          </>
        }
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="access mappings">
        {(data) => {
          const order = data.providers.flatMap((p) =>
            data.mappings.filter((m) => m.providerId === p.id).map((m) => m.id),
          );
          return data.providers.length === 0 ? (
            <p className="text-sm">No single sign-on provider is configured yet.</p>
          ) : (
            <div ref={focus.container}>
              {data.providers.map((p) => {
                const mappings = data.mappings.filter((m) => m.providerId === p.id);
                return (
                  <ListSection
                    key={p.id}
                    id={`sso-mappings-${p.id}`}
                    title={p.displayName}
                    count={mappings.length}
                    addLabel={`Add a mapping to ${p.displayName}`}
                    onAdd={(opener) => openAdd(p, opener)}
                    {...(addTo?.id === p.id ? { addRef: panel.addRef } : {})}
                    description={`Matches the ${p.accessClaim === "roles" ? "app roles" : "groups"} claim${p.enabled ? "" : " (provider turned off)"}.`}
                  >
                    {p.accessClaim === "groups" && (
                      <p className="text-sm">
                        A person in more than 200 groups gets a token without the list, and their
                        sign-in is refused (their team access stays as it is). Have the provider
                        send only the groups assigned to the application, or map app roles instead.
                      </p>
                    )}
                    {mappings.length === 0 ? (
                      <ListEmpty
                        title="No mappings: nobody gets access through it."
                        addLabel={`Add a mapping to ${p.displayName}`}
                        onAdd={(opener) => openAdd(p, opener)}
                      />
                    ) : (
                      <Table caption={`Access mappings of ${p.displayName}`} hideCaption>
                        <TableHead>
                          <TableRow>
                            <TableHeader>App role or group</TableHeader>
                            <TableHeader>Team</TableHeader>
                            <TableHeader>Team role</TableHeader>
                            <TableHeader>
                              <span className="sr-only">Actions</span>
                            </TableHeader>
                          </TableRow>
                        </TableHead>
                        <TableBody>
                          {mappings.map((m) => (
                            <TableRow key={m.id}>
                              <TableRowHeader>
                                <code>{m.claimValue}</code>
                              </TableRowHeader>
                              <TableCell>{m.teamName}</TableCell>
                              <TableCell>{roleLabel(m.role)}</TableCell>
                              <TableCell>
                                <RowActions>
                                  <IconButton
                                    icon={Trash2Icon}
                                    label={`Delete mapping ${m.claimValue} to ${m.teamName}`}
                                    variant="danger"
                                    data-remove=""
                                    disabled={mutation.pending}
                                    onClick={(e) =>
                                      void remove(
                                        m,
                                        p.displayName,
                                        order.indexOf(m.id),
                                        eventTrigger(e),
                                      )
                                    }
                                  />
                                </RowActions>
                              </TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    )}
                  </ListSection>
                );
              })}
            </div>
          );
        }}
      </ResourceView>
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.returnFocus}
        title={addTo ? `Add a mapping to ${addTo.name}` : "Add a mapping"}
        description="People the provider sends this app role or group get the team role in that team at their next sign-in."
      >
        {addTo && state.status === "ready" ? (
          <AddMapping
            key={addTo.id}
            providerId={addTo.id}
            providerName={addTo.name}
            teams={state.data.teams}
            pending={mutation.pending}
            error={mutation.error}
            onAdd={async (input) => {
              const done = await mutation.run(
                () => createSsoMapping(addTo.id, input),
                () => `${input.claimValue} now gives ${roleLabel(input.role)}.`,
              );
              if (done) {
                panel.close();
                reload();
              }
              return done;
            }}
          />
        ) : null}
      </EntityPanel>
      {confirmDialog}
    </>
  );
}

function AddMapping({
  providerId,
  providerName,
  teams,
  pending,
  error,
  onAdd,
}: {
  readonly providerId: string;
  readonly providerName: string;
  readonly teams: readonly SiteTeam[];
  readonly pending: boolean;
  readonly error: Mutation["error"];
  readonly onAdd: (input: {
    claimValue: string;
    teamId: string;
    role: TeamRole;
  }) => Promise<boolean>;
}) {
  const [claimValue, setClaimValue] = useState("");
  const [teamId, setTeamId] = useState("");
  const [role, setRole] = useState<TeamRole>("member");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (await onAdd({ claimValue: claimValue.trim(), teamId, role })) {
      setClaimValue("");
      setTeamId("");
      setRole("member");
    }
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => void submit(e)}
      aria-label={`Add a mapping to ${providerName}`}
    >
      <Field label="App role or group">
        <TextInput
          required
          maxLength={256}
          name={`claim-${providerId}`}
          value={claimValue}
          onChange={(e) => setClaimValue(e.target.value)}
          placeholder="kaiju.research.member"
        />
      </Field>
      <Field label="Team">
        <Select required value={teamId} onChange={(e) => setTeamId(e.target.value)}>
          <option value="">Choose a team…</option>
          {teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Team role">
        <Select value={role} onChange={(e) => setRole(e.target.value as TeamRole)}>
          {MAPPABLE_ROLES.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </Select>
      </Field>
      {error ? <ErrorNotice error={error} /> : null}
      <div>
        <Button type="submit" variant="primary" disabled={pending}>
          Add mapping
        </Button>
      </div>
    </form>
  );
}
