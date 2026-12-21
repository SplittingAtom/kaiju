"use client";

import { useId, useRef } from "react";
import { makeAgentTeamOwned, type AgentDetail } from "../../../lib/admin/api/team/agent-builder";
import type { ApiResult } from "../../../lib/api/client";
import { Button, useConfirm } from "../../ui/console";

/** What the button and its confirmation say (spec 5.10, 5.12). */
export const teamOwnedWarning = (workspace: string): string =>
  `Builders and admins in ${workspace} will see this draft.`;

/** Whether the viewer is offered Make team-owned for `agent` (AB-10, spec 5.12). */
export function mayMakeTeamOwned(
  agent: Pick<AgentDetail, "scope" | "currentVersion" | "archivedAt" | "canEdit" | "ownerUserId">,
  viewer: { readonly userId: string; readonly permissions: readonly string[] },
): boolean {
  return (
    agent.scope === "personal" &&
    agent.currentVersion === null &&
    !agent.archivedAt &&
    agent.canEdit &&
    agent.ownerUserId === viewer.userId &&
    // Contributors and Team admins of this Workspace (the server checks the same right).
    viewer.permissions.includes("team.agents.build")
  );
}

/**
 * Make team-owned (KOBE-1045, Agent builder 5.12, AB-10), in the Overview beside Owner: the
 * member's never-published personal draft becomes the Workspace's, keeping its id, history and
 * scenarios. One way, so it asks first, saying who will see the draft. Not while the form has
 * unsaved edits (they would be lost when the switched draft loads).
 */
export function MakeTeamOwned({
  teamId,
  workspace,
  agent,
  dirty,
  busy,
  run,
  onSwitched,
}: {
  readonly teamId: string;
  /** The active Workspace's name. */
  readonly workspace: string;
  readonly agent: Pick<AgentDetail, "id" | "name">;
  readonly dirty: boolean;
  readonly busy: boolean;
  /** Runs the call with the page's mutation status (errors and notices show there). */
  readonly run: (
    call: () => Promise<ApiResult<{ readonly agent: AgentDetail }>>,
    notice: string,
  ) => Promise<unknown>;
  readonly onSwitched: (agent: AgentDetail) => void;
}) {
  const [confirm, dialog] = useConfirm();
  const button = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const warning = teamOwnedWarning(workspace);

  async function makeTeamOwned() {
    const yes = await confirm(
      {
        title: `Make ${agent.name} team-owned?`,
        description: `${warning} Its creator and the Workspace's admins can edit it, and it can't be made personal again.`,
        confirmLabel: "Make team-owned",
        tone: "primary",
      },
      button.current,
    );
    if (!yes) return;
    await run(async () => {
      const res = await makeAgentTeamOwned(teamId, agent.id);
      if (res.ok) onSwitched(res.data.agent);
      return res;
    }, `Team-owned. ${warning}`);
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        ref={button}
        type="button"
        size="sm"
        disabled={dirty || busy}
        aria-describedby={hintId}
        onClick={() => void makeTeamOwned()}
      >
        Make team-owned…
      </Button>
      <span id={hintId} className="text-sm text-console-muted">
        {dirty ? `Save your changes first. ${warning}` : warning}
      </span>
      {dialog}
    </div>
  );
}
