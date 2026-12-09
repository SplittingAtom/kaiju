"use client";

import { removeGrant } from "../../lib/admin/api/team/connector-grants";
import type { TeamConnector } from "../../lib/admin/api/team/connectors";
import { promoteToSite } from "../../lib/admin/api/team/site-credentials";
import type { Mutation } from "../admin/use-resource";
import { Button, eventTrigger, useConfirm } from "../ui/console";

/**
 * "Use this for all Workspaces" (KOBE-934, spec §7): copies the member's credential in this
 * Workspace to Site level (the server re-seals it), then asks whether to remove the copy here.
 * Kept, the Workspace copy goes on taking precedence in this Workspace.
 */
export function PromoteButton({
  teamId,
  connector: c,
  mutation,
  onChanged,
}: {
  readonly teamId: string;
  readonly connector: TeamConnector;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const [confirm, confirmDialog] = useConfirm();

  async function promote(trigger: HTMLElement | null) {
    const copied = await mutation.run(
      () => promoteToSite(teamId, c.id),
      () => "Copied to all Workspaces.",
    );
    if (!copied) return;
    const yes = await confirm(
      {
        title: "Remove the copy in this Workspace?",
        description: `Your credential for ${c.name} now works in all your Workspaces. Remove this Workspace's copy to use it here too, or keep the copy: it goes on being used here.`,
        confirmLabel: "Remove copy",
        cancelLabel: "Keep it",
        tone: "primary",
      },
      trigger,
    );
    if (yes) {
      await mutation.run(
        () => removeGrant(teamId, c.id),
        () => "Removed the copy in this Workspace.",
      );
    }
    onChanged();
  }

  return (
    <div className="mt-3">
      <Button disabled={mutation.pending} onClick={(e) => void promote(eventTrigger(e))}>
        Use this for all Workspaces
      </Button>
      {confirmDialog}
    </div>
  );
}
