"use client";

import { removeGrant } from "../../lib/admin/api/team/connector-grants";
import type { TeamConnector } from "../../lib/admin/api/team/connectors";
import { promoteToSite } from "../../lib/admin/api/team/site-credentials";
import type { Mutation } from "../admin/use-resource";
import { Button, eventTrigger, useConfirm } from "../ui/console";

/**
 * "Use this for all Workspaces" (KOBE-934, spec §7): copies the member's API key in this Workspace
 * to Site level (the server re-seals it), then asks whether to remove the copy here (kept, it goes
 * on taking precedence in this Workspace). An OAuth sign-in is moved instead, after a confirm.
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
    if (c.authKind === "oauth") return moveSignIn(trigger);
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

  /**
   * An OAuth sign-in is moved, not copied (one refresh token must not be renewed twice): the
   * member is told before anything happens, and nothing is asked after.
   */
  async function moveSignIn(trigger: HTMLElement | null) {
    const yes = await confirm(
      {
        title: "Move your sign-in to all Workspaces?",
        description: `Your sign-in for ${c.name} will be used in all your Workspaces and removed from this Workspace. If the service asks you to sign in again afterwards, do it once.`,
        confirmLabel: "Move it",
        cancelLabel: "Cancel",
        tone: "primary",
      },
      trigger,
    );
    if (!yes) return;
    await mutation.run(
      () => promoteToSite(teamId, c.id),
      () => "Moved to all Workspaces.",
    );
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
