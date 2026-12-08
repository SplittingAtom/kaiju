"use client";

import {
  grantAppTool,
  grantNeedsConfirm,
  revokeAppTool,
  type TeamConnector,
  type TeamConnectorTool,
  type ToolAnnotations,
} from "../../../lib/admin/api/team/connectors";
import { Checkbox, eventTrigger, type Confirm } from "../../ui/console";
import type { Mutation } from "../use-resource";

const HINT = "text-sm text-console-muted";

/**
 * KOBE-642: the per-app "Allow <app> to call this" checkboxes of a write tool (Team console →
 * Connectors, Write column). Without a grant an MCP App may call read-only tools only. The
 * checkbox is disabled while the grant would do nothing: the connector is not enabled, the tool
 * waits for a site admin, or the saved exposure leaves it out (a grant never widens exposure).
 * A destructive or unannotated tool shows its annotations and asks for a confirm.
 */
export function AppGrantChecks({
  teamId,
  connector: c,
  tool: t,
  mutation,
  confirm,
  onChanged,
}: {
  readonly teamId: string;
  readonly connector: TeamConnector;
  readonly tool: TeamConnectorTool;
  readonly mutation: Mutation;
  readonly confirm: Confirm;
  readonly onChanged: () => void;
}) {
  const apps = c.apps ?? [];
  if (apps.length === 0 || t.readOnly || t.appVisible === false || t.annotations === undefined) {
    return null;
  }
  const inert = inertReason(c, t);
  const warn = grantNeedsConfirm(t);

  async function toggle(uri: string, title: string, trigger: HTMLElement | null) {
    const grant = c.appGrants?.find((g) => g.templateUri === uri && g.tool === t.name);
    if (grant) {
      const done = await mutation.run(
        () => revokeAppTool(teamId, c.id, grant.id),
        () => `${title} may no longer call ${t.name}.`,
      );
      if (done) onChanged();
      return;
    }
    if (warn) {
      const yes = await confirm(
        {
          title: `Allow ${title} to call ${t.name}?`,
          description: `${t.name} may delete or overwrite data (${annotationText(t.annotations)}). Members using ${title} can run it from the app without an approval; deny and ask rules still apply.`,
          confirmLabel: `Allow ${title}`,
        },
        trigger,
      );
      if (!yes) return;
    }
    const done = await mutation.run(
      () => grantAppTool(teamId, c.id, uri, t.name, warn),
      () => `${title} may now call ${t.name}.`,
    );
    if (done) onChanged();
  }

  return (
    <span className="flex flex-col gap-1">
      {apps.map((app) => (
        <Checkbox
          key={app.uri}
          label={`Allow ${app.title} to call this`}
          checked={
            inert === undefined &&
            (c.appGrants ?? []).some((g) => g.templateUri === app.uri && g.tool === t.name)
          }
          disabled={mutation.pending || inert !== undefined}
          {...(inert === undefined ? {} : { hint: inert })}
          onChange={(e) => void toggle(app.uri, app.title, eventTrigger(e))}
        />
      ))}
      {warn ? (
        <span className={HINT}>
          May delete or overwrite data: {annotationText(t.annotations)}. Granting asks you to
          confirm.
        </span>
      ) : null}
    </span>
  );
}

/** Why a grant would do nothing now, or undefined when it can be given. */
function inertReason(c: TeamConnector, t: TeamConnectorTool): string | undefined {
  if (!c.enabled) return "Enable the connector first.";
  if (t.status === "drifted") return "Waiting for a site admin's review.";
  if (c.exposure === "read_only") return "The team exposes read-only tools only.";
  if (c.exposure === "custom" && !c.enabledTools.includes(t.piName)) {
    return "Not among the team's chosen tools.";
  }
  return undefined;
}

/** The tool's annotations as the server pinned them; none means "treated as destructive". */
export function annotationText(a: ToolAnnotations | undefined): string {
  const set = Object.entries(a ?? {}).filter(([, v]) => typeof v === "boolean");
  return set.length === 0
    ? "no annotations, so treated as destructive"
    : set.map(([k, v]) => `${k}: ${String(v)}`).join(", ");
}
