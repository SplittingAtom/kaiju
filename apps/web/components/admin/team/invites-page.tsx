"use client";

import { XIcon } from "lucide-react";
import {
  listTeamInvites,
  revokeTeamInvite,
  type TeamInvite,
} from "../../../lib/admin/api/team/invites";
import { roleLabel } from "../../../lib/teams";
import {
  Badge,
  IconButton,
  ListEmpty,
  ListSection,
  PageHeader,
  RowActions,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  eventTrigger,
  useConfirm,
  useEntityPanel,
} from "../../ui/console";
import { useTeamAccess } from "../console-context";
import { PageMutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useFocusAfterRemoval } from "../use-focus-after-removal";
import { useMutation, useResource } from "../use-resource";
import { INVITE_TO_TEAM, InviteToTeamPanel } from "./invite-form";

/** The list's heading: focus lands here when a revoke empties the list. */
const HEADING = "open-invitations";

/**
 * Team invitations (KOBE-13; `/v1/team/invites`). The answer is the same whether or not the
 * address has a Kaiju account, so the page never says which. List first (KOBE-998, LP-B): the
 * + by "Open invitations (N)" opens "Invite to the team" in a side panel.
 */
export function TeamInvitesPage() {
  const access = useTeamAccess();
  const teamId = access.team.id;
  const { state, reload } = useResource(() => listTeamInvites(teamId));
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const panel = useEntityPanel<never>();
  const focus = useFocusAfterRemoval(
    state.status === "ready" ? state.data.map((i) => i.id) : null,
    HEADING,
  );

  function openInvite(trigger: HTMLElement | null) {
    mutation.clear();
    panel.create(trigger);
  }

  async function revoke(invite: TeamInvite, index: number, trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: `Revoke the invitation to ${invite.email}?`,
        description: "The link in their email stops working. You can invite them again later.",
        confirmLabel: "Revoke",
      },
      trigger,
    );
    if (!yes) return;
    const done = await mutation.run(
      () => revokeTeamInvite(teamId, invite.id),
      () => `Revoked the invitation to ${invite.email}.`,
    );
    if (done) {
      focus.removed(invite.id, index);
      reload();
    }
  }

  return (
    <>
      <PageHeader
        title="Invitations"
        description="Invitations last 14 days. Someone without a Kaiju account also needs a site invitation from a site admin; they see yours after they sign up."
      />
      <PageMutationStatus error={mutation.error} notice={mutation.notice} panelOpen={panel.open} />
      <ListSection
        id={HEADING}
        title="Open invitations"
        count={state.status === "ready" ? state.data.length : null}
        addLabel={INVITE_TO_TEAM}
        onAdd={openInvite}
        addRef={panel.addRef}
      >
        <ResourceView state={state} label="invitations">
          {(invites) =>
            invites.length === 0 ? (
              <ListEmpty
                title="No open invitations."
                addLabel={INVITE_TO_TEAM}
                onAdd={openInvite}
              />
            ) : (
              <div ref={focus.container}>
                <Table caption={`Open invitations to ${access.team.name}`} hideCaption>
                  <TableHead>
                    <TableRow>
                      <TableHeader>Email</TableHeader>
                      <TableHeader>Role</TableHeader>
                      <TableHeader>Invited by</TableHeader>
                      <TableHeader>Expires</TableHeader>
                      <TableHeader>Status</TableHeader>
                      <TableHeader>
                        <span className="sr-only">Actions</span>
                      </TableHeader>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {invites.map((i, index) => (
                      <TableRow key={i.id}>
                        <TableRowHeader>{i.email}</TableRowHeader>
                        <TableCell>{roleLabel(i.role)}</TableCell>
                        <TableCell>{i.invitedBy.name}</TableCell>
                        <TableCell>
                          <DateTime value={i.expiresAt} />
                        </TableCell>
                        <TableCell>
                          {i.status === "expired" ? (
                            <Badge tone="attention">Expired</Badge>
                          ) : (
                            <Badge>Pending</Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <RowActions>
                            <IconButton
                              icon={XIcon}
                              label={`Revoke the invitation to ${i.email}`}
                              variant="danger"
                              data-remove=""
                              disabled={mutation.pending}
                              onClick={(e) => void revoke(i, index, eventTrigger(e))}
                            />
                          </RowActions>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </ResourceView>
      </ListSection>
      <InviteToTeamPanel teamId={teamId} panel={panel} mutation={mutation} onInvited={reload} />
      {confirmDialog}
    </>
  );
}
