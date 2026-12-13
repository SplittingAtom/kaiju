"use client";

import { PencilIcon, ShieldAlertIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import type { ApiResult } from "../../../lib/api/client";
import {
  TEAM_SLUG_PATTERN,
  createTeam,
  listSiteTeams,
  renameTeam,
  type SiteTeam,
} from "../../../lib/admin/api/site/teams";
import { getSiteSettings } from "../../../lib/admin/api/site/settings";
import type { DeletionRule } from "../../../lib/admin/api/site/team-deletion";
import { listUsers, type SiteUser } from "../../../lib/admin/api/site/users";
import { canAskToDeleteWorkspace, slugFromTeamName } from "../../../lib/admin/rules";
import {
  TEAM_FILTER_LABELS,
  matchesTeamFilter,
  teamStateLabel,
  type TeamFilter,
} from "../../../lib/workspace-deletion";
import {
  Button,
  EmptyState,
  EntityPanel,
  Field,
  FormRow,
  IconButton,
  ListEmpty,
  ListSection,
  PageHeader,
  RowActions,
  RowName,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  TextInput,
  useEntityPanel,
  type EntityPanelState,
} from "../../ui/console";
import { useSiteAccess } from "../console-context";
import { ErrorNotice, PageMutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { RequestDeletionDialog } from "./team-deletion-dialogs";
import { TeamDeletionPanel } from "./team-deletion-panel";
import { TeamMembersPanel } from "./team-members-panel";

interface TeamsData {
  readonly teams: readonly SiteTeam[];
  readonly users: readonly SiteUser[];
  /** Who may delete a Workspace (KOBE-791); null when the settings could not be read. */
  readonly deletionRule: DeletionRule | null;
}

async function loadTeams(): Promise<ApiResult<TeamsData>> {
  const [teams, users, settings] = await Promise.all([
    listSiteTeams(),
    listUsers(),
    getSiteSettings(),
  ]);
  if (!teams.ok) return teams;
  if (!users.ok) return users;
  const deletionRule = settings.ok ? (settings.data.workspaceDeletionRule ?? null) : null;
  return { ok: true, status: 200, data: { teams: teams.data, users: users.data, deletionRule } };
}

/** What a row may offer for its deletion: computed once per page from the rule and the role. */
interface DeletionAccess {
  readonly viewerId: string;
  /** Delete workspace… is shown (the server's guard decides again). */
  readonly mayAsk: boolean;
}

/**
 * Teams (spec D5/D8; `/v1/site/teams`). Site admins create a team with its first team admin,
 * rename teams and manage each team's members (KOBE-638: add existing users without an
 * invitation, change roles, remove); never their own membership (break-glass stays the way in).
 */
export function TeamsPage() {
  const { state, reload } = useResource(loadTeams);
  const mutation = useMutation();
  const access = useSiteAccess();
  const [filter, setFilter] = useState<TeamFilter>("current");
  const panel = useEntityPanel<SiteTeam>();
  const create = (trigger: HTMLElement | null) => {
    mutation.clear();
    panel.create(trigger);
  };

  return (
    <>
      <PageHeader
        title="Teams"
        description="Teams are walls: each has its own members, agents and data. Site admins create teams, name the first team admin and can add existing users, change their team roles or remove them; the team's admins manage members too and see every change in the team's audit log. You can't add yourself: site admins reach team content only through break-glass. Deleting a workspace takes a request and an approval under the site's approval rule, then 30 days read-only before anything is deleted; any site admin can cancel until then."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ResourceView state={state} label="teams">
        {({ teams, users, deletionRule }) => {
          const shown = teams.filter((t) => matchesTeamFilter(t, filter));
          const deletion: DeletionAccess = {
            viewerId: access.user.id,
            mayAsk: canAskToDeleteWorkspace(access.siteRole, deletionRule),
          };
          // The open item, as last loaded (a rename shows at once).
          const view = panel.view;
          const current =
            view && view.mode !== "create"
              ? (teams.find((t) => t.id === view.item.id) ?? view.item)
              : null;
          return (
            <>
              <ListSection
                id="teams-list"
                title="Teams"
                count={shown.length}
                addLabel="Create a team"
                onAdd={create}
                addRef={panel.addRef}
                actions={
                  <FormRow className="mt-0">
                    <Field label="Show">
                      <Select
                        value={filter}
                        onChange={(e) => setFilter(e.target.value as TeamFilter)}
                      >
                        {(Object.keys(TEAM_FILTER_LABELS) as TeamFilter[]).map((f) => (
                          <option key={f} value={f}>
                            {TEAM_FILTER_LABELS[f]}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  </FormRow>
                }
              >
                {shown.length === 0 ? (
                  filter === "current" ? (
                    <ListEmpty title="No teams yet." addLabel="Create a team" onAdd={create} />
                  ) : (
                    <EmptyState
                      title={
                        filter === "deleted"
                          ? "No deleted workspaces."
                          : "No deletion is requested or pending."
                      }
                    />
                  )
                ) : (
                  <Table caption={shown.length === 1 ? "1 team" : `${shown.length} teams`}>
                    <TableHead>
                      <TableRow>
                        <TableHeader>Name</TableHeader>
                        <TableHeader>Slug</TableHeader>
                        <TableHeader>State</TableHeader>
                        <TableHeader>Created</TableHeader>
                        <TableHeader>
                          <span className="sr-only">Actions</span>
                        </TableHeader>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {shown.map((t) => (
                        <TeamRow
                          key={t.id}
                          team={t}
                          panel={panel}
                          pending={mutation.pending}
                          clearStatus={mutation.clear}
                          deletion={deletion}
                          onChanged={reload}
                        />
                      ))}
                    </TableBody>
                  </Table>
                )}
              </ListSection>
              <EntityPanel
                open={panel.open}
                onOpenChange={panel.onOpenChange}
                returnFocus={panel.returnFocus}
                initialFocus={view?.mode === "details" ? "title" : "field"}
                title={
                  current === null
                    ? "Create a team"
                    : view?.mode === "edit"
                      ? `Rename ${current.name}`
                      : current.name
                }
              >
                {view?.mode === "create" && (
                  <CreateTeam
                    users={users}
                    mutation={mutation}
                    onCreated={() => {
                      panel.close();
                      reload();
                    }}
                  />
                )}
                {view?.mode === "edit" && current && (
                  <RenameTeam
                    key={current.id}
                    team={current}
                    mutation={mutation}
                    onRenamed={() => {
                      panel.close();
                      reload();
                    }}
                  />
                )}
                {view?.mode === "details" && current && (
                  <TeamDetails
                    team={current}
                    onRename={() => {
                      mutation.clear();
                      panel.edit(current, null);
                    }}
                  />
                )}
              </EntityPanel>
            </>
          );
        }}
      </ResourceView>
    </>
  );
}

type Mutation = ReturnType<typeof useMutation>;

function CreateTeam({
  users,
  mutation,
  onCreated,
}: {
  readonly users: readonly SiteUser[];
  readonly mutation: Mutation;
  readonly onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [adminUserId, setAdminUserId] = useState("");
  const active = users.filter((u) => u.deactivatedAt === null);
  const effectiveSlug = slugEdited ? slug : slugFromTeamName(name);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = { name: name.trim(), slug: effectiveSlug, adminUserId };
    const done = await mutation.run(
      () => createTeam(input),
      (team) => `Created ${team.name}.`,
    );
    if (done) {
      setName("");
      setSlug("");
      setSlugEdited(false);
      setAdminUserId("");
      onCreated();
    }
  }

  return (
    <form onSubmit={onSubmit} aria-label="Create a team" className="flex flex-col gap-3">
      <Field label="Name">
        <TextInput
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Slug">
        <TextInput
          required
          maxLength={32}
          pattern={TEAM_SLUG_PATTERN}
          aria-describedby="team-slug-hint"
          value={effectiveSlug}
          onChange={(e) => {
            setSlugEdited(true);
            setSlug(e.target.value);
          }}
        />
      </Field>
      <p id="team-slug-hint" className="m-0 text-sm text-console-muted">
        Lowercase letters, digits and hyphens. The slug becomes part of the team&apos;s sandbox
        namespace name and can&apos;t be changed later.
      </p>
      <Field label="First team admin">
        <Select required value={adminUserId} onChange={(e) => setAdminUserId(e.target.value)}>
          <option value="">Choose a user…</option>
          {active.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} ({u.email})
            </option>
          ))}
        </Select>
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      {/* The slug's pattern is checked by the browser on submit, with its own message. */}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          Create team
        </Button>
      </div>
    </form>
  );
}

function RenameTeam({
  team,
  mutation,
  onRenamed,
}: {
  readonly team: SiteTeam;
  readonly mutation: Mutation;
  readonly onRenamed: () => void;
}) {
  const [name, setName] = useState(team.name);
  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => renameTeam(team.id, name.trim()),
      (renamed) => `Renamed to ${renamed.name}.`,
    );
    if (done) onRenamed();
  }
  return (
    <form onSubmit={onSubmit} aria-label={`Rename ${team.name}`} className="flex flex-col gap-3">
      <Field label="Name">
        <TextInput
          required
          maxLength={100}
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** A team's details (LP-5): what it is, Rename, and its members (KOBE-638). */
function TeamDetails({
  team,
  onRename,
}: {
  readonly team: SiteTeam;
  readonly onRename: () => void;
}) {
  const deleted = (team.state ?? "active") === "deleted";
  return (
    <div className="flex flex-col gap-4">
      <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-console-muted">Slug</dt>
        <dd className="m-0">
          <code>{team.slug}</code>
        </dd>
        <dt className="text-console-muted">State</dt>
        <dd className="m-0">{teamStateLabel(team)}</dd>
        <dt className="text-console-muted">Created</dt>
        <dd className="m-0">
          <DateTime value={team.createdAt} />
        </dd>
      </dl>
      {!deleted && (
        <div>
          <Button onClick={onRename}>
            <PencilIcon aria-hidden />
            Rename
          </Button>
        </div>
      )}
      {!deleted && <TeamMembersPanel team={team} />}
    </div>
  );
}

function TeamRow({
  team,
  panel,
  pending,
  clearStatus,
  deletion,
  onChanged,
}: {
  readonly team: SiteTeam;
  readonly panel: EntityPanelState<SiteTeam>;
  readonly pending: boolean;
  /** Clears an earlier action's error or notice before a panel opens. */
  readonly clearStatus: () => void;
  readonly deletion: DeletionAccess;
  readonly onChanged: () => void;
}) {
  const [showDeletion, setShowDeletion] = useState(false);
  const [asking, setAsking] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const state = team.state ?? "active";
  const deleted = state === "deleted";
  // A request, an approval or a deletion under way: the row offers its deletion panel.
  const inDeletion = state !== "active" || team.deletionRequested === true;

  return (
    <>
      {/* The Site home's active sessions link here (KOBE-851). */}
      <TableRow id={`team-${team.id}`}>
        <TableRowHeader>
          <RowName
            onClick={(e) => {
              clearStatus();
              panel.details(team, e.currentTarget);
            }}
          >
            {team.name}
          </RowName>
        </TableRowHeader>
        <TableCell>
          <code>{team.slug}</code>
        </TableCell>
        <TableCell>{teamStateLabel(team)}</TableCell>
        <TableCell>
          <DateTime value={team.createdAt} />
        </TableCell>
        <TableCell>
          <RowActions>
            {!deleted && (
              <IconButton
                icon={PencilIcon}
                label={`Rename ${team.name}`}
                disabled={pending}
                onClick={(e) => {
                  clearStatus();
                  panel.edit(team, e.currentTarget);
                }}
              />
            )}
            {!deleted && (
              <IconButton
                icon={UsersIcon}
                label={`Manage members of ${team.name}`}
                onClick={(e) => {
                  clearStatus();
                  panel.details(team, e.currentTarget);
                }}
              />
            )}
            {inDeletion ? (
              <IconButton
                icon={ShieldAlertIcon}
                label={`Deletion of ${team.name}`}
                aria-expanded={showDeletion}
                aria-controls={`deletion-${team.id}`}
                onClick={() => setShowDeletion((v) => !v)}
              />
            ) : (
              deletion.mayAsk && (
                <IconButton
                  ref={deleteButton}
                  icon={Trash2Icon}
                  variant="danger"
                  label={`Delete workspace ${team.name}`}
                  onClick={() => setAsking(true)}
                />
              )
            )}
          </RowActions>
          <RequestDeletionDialog
            open={asking}
            onOpenChange={setAsking}
            team={team}
            returnFocus={() => deleteButton.current}
            onDone={() => {
              // The row now shows its deletion panel, with what comes next.
              setShowDeletion(true);
              onChanged();
            }}
          />
        </TableCell>
      </TableRow>
      {showDeletion && inDeletion && (
        <TableRow id={`deletion-${team.id}`}>
          <TableCell colSpan={5}>
            <TeamDeletionPanel team={team} viewerId={deletion.viewerId} onChanged={onChanged} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
