"use client";

import {
  setTeamConnectorResources,
  type TeamConnectorResources,
} from "../../../lib/admin/api/team/connector-resources";
import { Switch } from "../../ui/console";
import { useTeamAccess } from "../console-context";
import type { Mutation } from "../use-resource";

/**
 * KOBE-1122 (CR-3; spec connector-resources §4.2): whether the Workspace's agents may read this
 * connector's resources. Shown only once a Site admin lets agents read them (CR-1); on by
 * default, a Workspace admin can turn it off. Resources are read-only, so every exposure has
 * them; each read uses the member's own access to the connector.
 */
export function ConnectorResourcesSwitch({
  teamId,
  connectorName,
  resources,
  mutation,
  onChanged,
}: {
  readonly teamId: string;
  readonly connectorName: string;
  readonly resources: TeamConnectorResources;
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const canManage = useTeamAccess().permissions.includes("team.connectors.manage");

  async function change(next: boolean) {
    const done = await mutation.run(
      () => setTeamConnectorResources(teamId, resources.connectorId, next),
      () =>
        next
          ? `Agents in this Workspace can read the resources of ${connectorName}.`
          : `Agents in this Workspace no longer read the resources of ${connectorName}.`,
    );
    if (done) onChanged();
  }

  return (
    <div className="mt-3">
      <Switch
        label="Agents may read its resources"
        hint="Documents, schemas and files the connector publishes, read with each member's own access. Read-only, under every exposure."
        checked={resources.enabled}
        disabled={!canManage || mutation.pending}
        onCheckedChange={(next) => void change(next)}
      />
    </div>
  );
}
