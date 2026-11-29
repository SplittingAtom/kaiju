"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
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
  Field,
  FormRow,
  PageHeader,
  Section,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  TextInput,
} from "../../ui/console";
import { useSiteAccess } from "../console-context";
import { MutationStatus } from "../error-notice";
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

  return (
    <>
      <PageHeader
        title="Teams"
        description="Teams are walls: each has its own members, agents and data. Site admins create teams, name the first team admin and can add existing users, change their team roles or remove them; the team's admins manage members too and see every change in the team's audit log. You can't add yourself: site admins reach team content only through break-glass. Deleting a workspace takes a request and an approval under the site's approval rule, then 30 days read-only before anything is deleted; any site admin can cancel until then."
      />
      <MutationStatus error={mutation.error} notice={mutation.notice} />
      <ResourceView state={state} label="teams">
        {({ teams, users, deletionRule }) => {
          const shown = teams.filter((t) => matchesTeamFilter(t, filter));
          const deletion: DeletionAccess = {
            viewerId: access.user.id,
            mayAsk: canAskToDeleteWorkspace(access.siteRole, deletionRule),
          };
          return (
            <>
              <CreateTeam users={users} mutation={mutation} onCreated={reload} />
              <FormRow className="mt-6">
                <Field label="Show">
                  <Select value={filter} onChange={(e) => setFilter(e.target.value as TeamFilter)}>
                    {(Object.keys(TEAM_FILTER_LABELS) as TeamFilter[]).map((f) => (
                      <option key={f} value={f}>
                        {TEAM_FILTER_LABELS[f]}
                      </option>
                    ))}
                  </Select>
                </Field>
              </FormRow>
              {shown.length === 0 ? (
                <EmptyState
                  title={
                    filter === "current"
                      ? "No teams yet."
                      : filter === "deleted"
                        ? "No deleted workspaces."
                        : "No deletion is requested or pending."
                  }
                  className="mt-6"
                />
              ) : (
                <Table
                  className="mt-6"
                  caption={shown.length === 1 ? "1 team" : `${shown.length} teams`}
                >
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
                        mutation={mutation}
                        deletion={deletion}
                        onChanged={reload}
                      />
                    ))}
                  </TableBody>
                </Table>
              )}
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
    <Section title="Create a team">
      <form onSubmit={onSubmit} aria-label="Create a team">
        <FormRow className="mt-0">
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
          {/* The slug's pattern is checked by the browser on submit, with its own message. */}
          <Button type="submit" variant="primary" disabled={mutation.pending}>
            Create team
          </Button>
        </FormRow>
      </form>
      <p id="team-slug-hint" className="m-0 text-sm text-console-muted">
        Lowercase letters, digits and hyphens. The slug becomes part of the team&apos;s sandbox
        namespace name and can&apos;t be changed later.
      </p>
    </Section>
  );
}

function TeamRow({
  team,
  mutation,
  deletion,
  onChanged: onRenamed,
}: {
  readonly team: SiteTeam;
  readonly mutation: Mutation;
  readonly deletion: DeletionAccess;
  readonly onChanged: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(team.name);
  const [showRoster, setShowRoster] = useState(false);
  const [showDeletion, setShowDeletion] = useState(false);
  const [asking, setAsking] = useState(false);
  const renameButton = useRef<HTMLButtonElement>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const state = team.state ?? "active";
  const deleted = state === "deleted";
  // A request, an approval or a deletion under way: the row offers its deletion panel.
  const inDeletion = state !== "active" || team.deletionRequested === true;
  const wasRenaming = useRef(false);

  // Focus follows the inline form: into it on open, back to Rename on close.
  useEffect(() => {
    if (wasRenaming.current && !renaming) renameButton.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  function stopRenaming() {
    setName(team.name);
    setRenaming(false);
  }

  async function onRename(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => renameTeam(team.id, name.trim()),
      (renamed) => `Renamed to ${renamed.name}.`,
    );
    if (done) {
      setRenaming(false);
      onRenamed();
    }
  }

  return (
    <>
      {/* The Site home's active sessions link here (KOBE-851). */}
      <TableRow id={`team-${team.id}`}>
        <TableRowHeader>
          {renaming ? (
            <form
              onSubmit={onRename}
              className="flex flex-wrap items-center gap-1.5"
              aria-label={`Rename ${team.name}`}
            >
              <label>
                <span className="sr-only">New name for {team.name}</span>
                <TextInput
                  required
                  maxLength={100}
                  className="font-normal"
                  autoFocus
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <Button type="submit" size="sm" variant="primary" disabled={mutation.pending}>
                Save
              </Button>
              <Button size="sm" onClick={stopRenaming}>
                Cancel
              </Button>
            </form>
          ) : (
            team.name
          )}
        </TableRowHeader>
        <TableCell>
          <code>{team.slug}</code>
        </TableCell>
        <TableCell>{teamStateLabel(team)}</TableCell>
        <TableCell>
          <DateTime value={team.createdAt} />
        </TableCell>
        <TableCell>
          <div className="flex flex-wrap gap-1.5">
            {!renaming && !deleted && (
              <Button size="sm" ref={renameButton} onClick={() => setRenaming(true)}>
                Rename<span className="sr-only"> {team.name}</span>
              </Button>
            )}
            {!deleted && (
              <Button
                size="sm"
                aria-expanded={showRoster}
                aria-controls={`roster-${team.id}`}
                onClick={() => setShowRoster((v) => !v)}
              >
                {showRoster ? "Hide members" : "Manage members"}
                <span className="sr-only"> of {team.name}</span>
              </Button>
            )}
            {inDeletion ? (
              <Button
                size="sm"
                aria-expanded={showDeletion}
                aria-controls={`deletion-${team.id}`}
                onClick={() => setShowDeletion((v) => !v)}
              >
                {showDeletion ? "Hide deletion" : "Deletion"}
                <span className="sr-only"> of {team.name}</span>
              </Button>
            ) : (
              deletion.mayAsk && (
                <Button
                  size="sm"
                  variant="danger"
                  ref={deleteButton}
                  onClick={() => setAsking(true)}
                >
                  Delete workspace…<span className="sr-only"> {team.name}</span>
                </Button>
              )
            )}
          </div>
          <RequestDeletionDialog
            open={asking}
            onOpenChange={setAsking}
            team={team}
            returnFocus={() => deleteButton.current}
            onDone={() => {
              // The row now shows its deletion panel, with what comes next.
              setShowDeletion(true);
              onRenamed();
            }}
          />
        </TableCell>
      </TableRow>
      {showRoster && !deleted && (
        <TableRow id={`roster-${team.id}`}>
          <TableCell colSpan={5}>
            <TeamMembersPanel team={team} />
          </TableCell>
        </TableRow>
      )}
      {showDeletion && inDeletion && (
        <TableRow id={`deletion-${team.id}`}>
          <TableCell colSpan={5}>
            <TeamDeletionPanel team={team} viewerId={deletion.viewerId} onChanged={onRenamed} />
          </TableCell>
        </TableRow>
      )}
    </>
  );
}
