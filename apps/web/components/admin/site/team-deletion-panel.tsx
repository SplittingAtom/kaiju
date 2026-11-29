"use client";

import { useRef, useState, type MouseEvent } from "react";
import type { ApiResult } from "../../../lib/api/client";
import {
  confirmWorkspaceDeletion,
  denyWorkspaceDeletion,
  getWorkspaceDeletion,
  withdrawWorkspaceDeletion,
  type WorkspaceDeletion,
} from "../../../lib/admin/api/site/team-deletion";
import type { SiteTeam } from "../../../lib/admin/api/site/teams";
import { RULE_LABELS, deletionDate, deletionDateTime } from "../../../lib/workspace-deletion";
import { Button, eventTrigger, useConfirm } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { DateTime, ResourceView } from "../parts";
import { useMutation, useResource } from "../use-resource";
import { ApproveDeletionDialog, CancelDeletionDialog } from "./team-deletion-dialogs";
import { DeletionBlockers } from "./team-deletion-summary";

const nameOf = (p: { readonly name: string | null } | null | undefined) =>
  p?.name ?? "a site admin";

/**
 * A Workspace's deletion in Site console › Teams (KOBE-791, spec delete-workspace §5.15): where it
 * stands, and only the actions the server says the viewer may take under the approval rule
 * (approve, deny, withdraw, confirm, cancel). Nothing here deactivates anyone.
 */
export function TeamDeletionPanel({
  team,
  viewerId,
  onChanged,
}: {
  readonly team: SiteTeam;
  readonly viewerId: string;
  readonly onChanged: () => void;
}) {
  const { state, reload } = useResource(() => getWorkspaceDeletion(team.id));
  const mutation = useMutation();
  const [confirm, confirmDialog] = useConfirm();
  const [dialog, setDialog] = useState<"approve" | "cancel" | null>(null);
  // A dialog's success, announced in the panel's live region (the dialog has closed).
  const [notice, setNotice] = useState<string | null>(null);
  const approveButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  const changed = () => {
    reload();
    onChanged();
  };

  async function simple(
    e: MouseEvent<HTMLButtonElement>,
    ask: { title: string; description: string; confirmLabel: string; tone?: "danger" | "primary" },
    change: () => Promise<ApiResult<WorkspaceDeletion>>,
    notice: string,
  ) {
    if (!(await confirm(ask, eventTrigger(e)))) return;
    setNotice(null);
    if (await mutation.run(change, () => notice)) changed();
  }

  return (
    <section aria-label={`Deletion of ${team.name}`} className="flex flex-col gap-2">
      <ResourceView state={state} label="the deletion">
        {(d) => (
          <>
            <Status deletion={d} team={team} />
            <DeletionBlockers deletion={d} />
            <div className="flex flex-wrap gap-1.5">
              {d.actions.approve && (
                <Button
                  size="sm"
                  variant="danger"
                  ref={approveButton}
                  onClick={() => setDialog("approve")}
                >
                  Approve deletion…
                </Button>
              )}
              {d.actions.deny && (
                <Button
                  size="sm"
                  onClick={(e) =>
                    void simple(
                      e,
                      {
                        title: `Deny the deletion of ${team.name}?`,
                        description: "The request is cleared; the workspace stays as it is.",
                        confirmLabel: "Deny",
                        tone: "primary",
                      },
                      () => denyWorkspaceDeletion(team.id),
                      `The deletion of ${team.name} was denied.`,
                    )
                  }
                >
                  Deny
                </Button>
              )}
              {d.actions.withdraw && (
                <Button
                  size="sm"
                  onClick={(e) =>
                    void simple(
                      e,
                      {
                        title: `Withdraw your request to delete ${team.name}?`,
                        description: "The request is cleared; the workspace stays as it is.",
                        confirmLabel: "Withdraw request",
                        tone: "primary",
                      },
                      () => withdrawWorkspaceDeletion(team.id),
                      `Your request to delete ${team.name} was withdrawn.`,
                    )
                  }
                >
                  Withdraw request
                </Button>
              )}
              {d.actions.confirm && (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={(e) =>
                    void simple(
                      e,
                      {
                        title: `Confirm the deletion of ${team.name} again?`,
                        description:
                          d.state === "deleting"
                            ? "The deletion stopped (a legal hold, or a step that kept failing) and nothing more was deleted. Confirming resumes it where it stopped."
                            : "A legal hold was released during the grace period. Confirming lets the deletion go ahead when the grace period ends.",
                        confirmLabel: "Confirm deletion",
                      },
                      () => confirmWorkspaceDeletion(team.id),
                      d.state === "deleting"
                        ? `The deletion of ${team.name} resumes.`
                        : `The deletion of ${team.name} is confirmed again.`,
                    )
                  }
                >
                  Confirm deletion
                </Button>
              )}
              {d.actions.cancel && (
                <Button size="sm" ref={cancelButton} onClick={() => setDialog("cancel")}>
                  Cancel deletion…
                </Button>
              )}
            </div>
          </>
        )}
      </ResourceView>
      <MutationStatus error={mutation.error} notice={mutation.notice ?? notice} />
      <ApproveDeletionDialog
        open={dialog === "approve"}
        onOpenChange={(open) => setDialog(open ? "approve" : null)}
        team={team}
        viewerId={viewerId}
        returnFocus={() => approveButton.current}
        onDone={(d) => {
          mutation.clear();
          setNotice(
            d.approval?.deleteAfter
              ? `${team.name} is now read-only and will be deleted on ${deletionDate(d.approval.deleteAfter)}.`
              : `The deletion of ${team.name} is approved.`,
          );
          changed();
        }}
      />
      <CancelDeletionDialog
        open={dialog === "cancel"}
        onOpenChange={(open) => setDialog(open ? "cancel" : null)}
        team={team}
        returnFocus={() => cancelButton.current}
        onDone={() => {
          mutation.clear();
          setNotice(`The deletion of ${team.name} was cancelled. The workspace is active again.`);
          changed();
        }}
      />
      {confirmDialog}
    </section>
  );
}

function Status({
  deletion: d,
  team,
}: {
  readonly deletion: WorkspaceDeletion;
  readonly team: SiteTeam;
}) {
  const rule = `Approval rule: ${RULE_LABELS[d.rule]}.`;
  if (d.state === "active" && d.request) {
    return (
      <div>
        <p className="m-0">
          <strong>Deletion requested</strong> by {nameOf(d.request.requestedBy)},{" "}
          <DateTime value={d.request.requestedAt} />. {rule}
        </p>
        <p className="m-0 mt-1">
          Reason: <q>{d.request.reason}</q>
        </p>
        {d.request.requesterMayAct === false ? (
          <p className="m-0 mt-1">
            {nameOf(d.request.requestedBy)} can no longer ask for this deletion under the approval
            rule, so it can&apos;t be approved: deny it, and ask again if it is still needed.
          </p>
        ) : null}
      </div>
    );
  }
  if (d.state === "pending_deletion" && d.approval) {
    const a = d.approval;
    return (
      <div>
        <p className="m-0">
          <strong>Pending deletion</strong>: read-only until{" "}
          {a.deleteAfter ? (
            <time dateTime={a.deleteAfter}>{deletionDateTime(a.deleteAfter)}</time>
          ) : (
            "the end of the grace period"
          )}
          , then deleted. Asked by {nameOf(a.requestedBy)}, approved by {nameOf(a.approvedBy)}{" "}
          <DateTime value={a.approvedAt} />
          {a.selfApproved ? " (self-approved: no other site admin was active)" : ""}. {rule}
        </p>
        <p className="m-0 mt-1">
          Reason: <q>{a.reason}</q>
        </p>
        {a.confirmationNeeded ? (
          <p className="m-0 mt-1">
            A legal hold was released during the grace period: someone the approval rule allows must
            confirm the deletion again before it can go ahead.
          </p>
        ) : null}
      </div>
    );
  }
  if (d.state === "deleting") {
    return (
      <p className="m-0">
        <strong>Being deleted</strong>
        {team.deletionStep ? ` (step: ${team.deletionStep})` : ""}. It can no longer be cancelled.
      </p>
    );
  }
  if (d.state === "deleted") {
    return (
      <p className="m-0">
        <strong>Deleted</strong>
        {team.deletedAt ? ` on ${deletionDate(team.deletedAt)}` : ""}. Its audit log and records are
        kept.
      </p>
    );
  }
  return <p className="m-0">No deletion has been requested. {rule}</p>;
}
