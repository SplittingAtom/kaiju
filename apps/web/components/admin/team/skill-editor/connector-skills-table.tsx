"use client";

import { useState } from "react";
import {
  OPT_OUT_REASON_MAX,
  connectorSkillLabel,
  turnOffConnectorSkill,
  turnOnConnectorSkill,
  type ConnectorSkill,
} from "../../../../lib/admin/api/team/skill-installs";
import {
  Badge,
  Button,
  Field,
  Notice,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowHeader,
  TextInput,
} from "../../../ui/console";
import type { ApiResult } from "../../../../lib/api/client";

type Run = <T>(
  change: () => Promise<ApiResult<T>>,
  notice?: (data: T) => string | null | undefined,
) => Promise<boolean>;

/** What a connector skill's row says about it here (KOBE-1019, MS-2). */
const STATE: Record<ConnectorSkill["state"], string> = {
  on: "On by default",
  off: "Turned off in this Workspace",
  name_conflict: "Not added: a skill of this Workspace has the same name",
  connector_off: "Its connector is off in this Workspace",
  pending: "Being added",
};

/**
 * Skills from connectors (KOBE-1019, Skills over MCP MS-2): they come with their connector and
 * leave with it. Access is On by default and the version follows the Site admin's approvals: a
 * Workspace admin can only **Turn off in this Workspace** (with an optional reason; kept when the
 * connector is turned off and on again) and **Turn on again**.
 */
export function ConnectorSkillsTable({
  teamId,
  skills,
  canManage,
  pending,
  run,
}: {
  readonly teamId: string;
  readonly skills: readonly ConnectorSkill[];
  readonly canManage: boolean;
  readonly pending: boolean;
  readonly run: Run;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  async function turnOff(s: ConnectorSkill) {
    const given = reason.trim();
    const done = await run(
      () => turnOffConnectorSkill(teamId, s.skillId, given === "" ? undefined : given),
      () => `Turned off ${connectorSkillLabel(s)} in this Workspace.`,
    );
    if (done) {
      setAsking(null);
      setReason("");
    }
  }

  return (
    <Table caption="Skills from connectors">
      <TableHead>
        <TableRow>
          <TableHeader>Skill</TableHeader>
          <TableHeader>Version</TableHeader>
          <TableHeader>Access</TableHeader>
          {canManage && (
            <TableHeader>
              <span className="sr-only">Actions</span>
            </TableHeader>
          )}
        </TableRow>
      </TableHead>
      <TableBody>
        {skills.map((s) => {
          const label = connectorSkillLabel(s);
          return (
            <TableRow key={s.skillId}>
              <TableRowHeader>
                {label} <Badge tone="accent">{`From connector ${s.connector.name}`}</Badge>
                <div className="text-sm text-console-muted">{s.name}</div>
              </TableRowHeader>
              <TableCell>
                {s.semver ?? "None approved"}
                <div className="text-sm text-console-muted">Track latest</div>
              </TableCell>
              <TableCell>
                {STATE[s.state]}
                {s.state === "name_conflict" && (
                  <Notice tone="warn" role="status" className="mt-1">
                    {`Rename or archive this Workspace's ${s.name} to get the connector's skill.`}
                  </Notice>
                )}
                {s.optOut && (
                  <div className="text-sm text-console-muted">
                    {`Reason: ${s.optOut.reason ?? "None given"}`}
                  </div>
                )}
              </TableCell>
              {canManage && (
                <TableCell>
                  {s.optOut ? (
                    <Button
                      disabled={pending}
                      aria-label={`Turn on ${label} again`}
                      onClick={() =>
                        void run(
                          () => turnOnConnectorSkill(teamId, s.skillId),
                          () => `Turned ${label} on again.`,
                        )
                      }
                    >
                      Turn on again
                    </Button>
                  ) : asking === s.skillId ? (
                    <form
                      className="flex flex-col gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void turnOff(s);
                      }}
                    >
                      <Field label="Reason (optional)">
                        <TextInput
                          value={reason}
                          maxLength={OPT_OUT_REASON_MAX}
                          onChange={(e) => setReason(e.target.value)}
                        />
                      </Field>
                      <div className="flex gap-2">
                        <Button type="submit" variant="danger" disabled={pending}>
                          Turn off
                        </Button>
                        <Button type="button" onClick={() => setAsking(null)}>
                          Cancel
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <Button
                      variant="danger"
                      disabled={pending}
                      aria-label={`Turn off ${label} in this Workspace`}
                      onClick={() => {
                        setReason("");
                        setAsking(s.skillId);
                      }}
                    >
                      Turn off in this Workspace
                    </Button>
                  )}
                </TableCell>
              )}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
