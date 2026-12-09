"use client";

import {
  allowsSiteCredentials,
  setMemberSiteCredentials,
  type TeamConnector,
} from "../../../lib/admin/api/team/connectors";
import { Switch } from "../../ui/console";
import { useTeamAccess } from "../console-context";
import type { Mutation } from "../use-resource";

/**
 * KOBE-934 (spec site-member-credentials, decision 3): whether members may use their own Site
 * credential for this connector here. On by default; off, each member needs a credential for this
 * Workspace and a run says so (no silent fallback). Shows no member's credential state.
 */
export function MemberSiteSwitch({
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
  const canManage = useTeamAccess().permissions.includes("team.connectors.manage");
  const on = allowsSiteCredentials(c);

  async function change(next: boolean) {
    const done = await mutation.run(
      () => setMemberSiteCredentials(teamId, c.id, next),
      () =>
        next
          ? `Members may use their Site credential for ${c.name}.`
          : `Members of this Workspace now need their own credential for ${c.name}.`,
    );
    if (done) onChanged();
  }

  return (
    <div className="mt-3">
      <Switch
        label="Members may use their Site credential"
        hint="A member's credential for all Workspaces works here. Off: members need a credential for this Workspace."
        checked={on}
        disabled={!canManage || mutation.pending}
        onCheckedChange={(next) => void change(next)}
      />
    </div>
  );
}
