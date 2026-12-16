"use client";

import { useState, type FormEvent } from "react";
import { inviteToTeam } from "../../../lib/admin/api/team/invites";
import { roleLabel, type TeamRole } from "../../../lib/teams";
import { Button, EntityPanel, Field, Select, TextInput } from "../../ui/console";
import type { EntityPanelState } from "../../ui/console";
import { ErrorNotice } from "../error-notice";
import type { Mutation } from "../use-resource";

/** The + and empty-state label, and the panel's title (KOBE-998). */
export const INVITE_TO_TEAM = "Invite to the team";

export const TEAM_ROLES: readonly TeamRole[] = ["team_admin", "contributor", "member"];

/**
 * The "Invite to the team" side panel (KOBE-998, LP-B), opened from Invitations and from Members
 * and roles. Its fields start empty on every open (the panel unmounts them on close); the page's
 * `mutation` carries the outcome, so the page announces it once the panel has closed.
 */
export function InviteToTeamPanel({
  teamId,
  panel,
  mutation,
  onInvited,
}: {
  readonly teamId: string;
  readonly panel: EntityPanelState<never>;
  readonly mutation: Mutation;
  readonly onInvited: () => void;
}) {
  return (
    <EntityPanel
      open={panel.open}
      onOpenChange={panel.onOpenChange}
      returnFocus={panel.returnFocus}
      title={INVITE_TO_TEAM}
      description="Invitations last 14 days. Someone without a Kaiju account also needs a site invitation from a site admin."
    >
      <InviteForm
        teamId={teamId}
        mutation={mutation}
        onInvited={() => {
          panel.close();
          onInvited();
        }}
      />
    </EntityPanel>
  );
}

function InviteForm({
  teamId,
  mutation,
  onInvited,
}: {
  readonly teamId: string;
  readonly mutation: Mutation;
  readonly onInvited: () => void;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TeamRole>("member");

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const address = email.trim();
    const done = await mutation.run(
      () => inviteToTeam(teamId, address, role),
      () =>
        `Invited ${address} as ${roleLabel(role)}. They join when they accept while signed in to Kaiju.`,
    );
    if (done) onInvited();
  }

  return (
    <form onSubmit={onSubmit} aria-label={INVITE_TO_TEAM} className="flex flex-col gap-3">
      <Field label="Email address" required>
        <TextInput
          type="email"
          required
          maxLength={254}
          autoComplete="off"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </Field>
      <Field label="Role">
        <Select value={role} onChange={(e) => setRole(e.target.value as TeamRole)}>
          {TEAM_ROLES.map((r) => (
            <option key={r} value={r}>
              {roleLabel(r)}
            </option>
          ))}
        </Select>
      </Field>
      {mutation.error && <ErrorNotice error={mutation.error} />}
      <div>
        <Button type="submit" variant="primary" loading={mutation.pending}>
          Send invitation
        </Button>
      </div>
    </form>
  );
}
