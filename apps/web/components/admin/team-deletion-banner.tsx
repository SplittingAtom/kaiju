import type { TeamAccess } from "../../lib/admin/nav/types";
import { deletionDate } from "../../lib/workspace-deletion";
import { Notice } from "../ui/console";

/**
 * Team console banner while the Workspace is pending deletion (KOBE-791, spec delete-workspace
 * §5.15): what it means for the team's admins, and no actions. Only a site admin can cancel a
 * deletion, in Site console › Teams; the Team console offers nothing to change it.
 */
export function TeamDeletionBanner({ team }: { readonly team: TeamAccess["team"] }) {
  if (team.state !== "pending_deletion") return null;
  const when = team.deleteAfter ? (
    <>
      on <time dateTime={team.deleteAfter}>{deletionDate(team.deleteAfter)}</time>
    </>
  ) : (
    "after its grace period"
  );
  return (
    <Notice tone="warn" title="This workspace is scheduled for deletion" className="mb-4">
      It will be deleted {when}. Until then it is read-only: you can see its settings, members and
      audit log, but nothing can be changed and no runs start. Members can download their own data
      with Export my data in the chat. Only a site admin can cancel the deletion.
    </Notice>
  );
}
