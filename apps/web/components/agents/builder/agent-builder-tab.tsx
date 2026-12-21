"use client";

import { useEffect, useMemo, useState } from "react";
import { fetchTeamAccess } from "../../../lib/admin/api/access";
import type { TeamAccess } from "../../../lib/admin/nav/types";
import type { ApiError, ApiResult } from "../../../lib/api/client";
import { ensureConsolePortal } from "../../ui/chat-portal";
import { ConsoleAccessContext } from "../../admin/console-context";
import { AgentBuilderPage } from "../../admin/team/agent-builder/agent-builder-page";
import { ColumnFallback, type ColumnFrame, type SheetState } from "./column-frame";

type Access =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly access: TeamAccess };

/** The member's access in the active team, as the server says (the editor's own checks use it). */
function useBuilderAccess(teamId: string, load: () => Promise<ApiResult<TeamAccess>>): Access {
  const [state, setState] = useState<Access>({ status: "loading" });
  useEffect(() => {
    let live = true;
    void load().then((res) => {
      if (live)
        setState(
          res.ok ? { status: "ready", access: res.data } : { status: "error", error: res.error },
        );
    });
    return () => {
      live = false;
    };
    // `load` is a stable default or a test stub; a team switch reads access again.
  }, [teamId]);
  return state;
}

/**
 * The agent builder beside the chat (KOBE-1035, spec docs/specs/agent-builder.md §5.3, AB-11,
 * AB-12, AB-22): one agent's draft in the artifact column, in the same shared editor as the
 * Agents page (column width), on the same live draft: Kaiju's edits show as they land with Undo,
 * a member edit during an agent turn is held and applied after it (AGB-1), Publish… is the
 * editor's own. Rights are today's (`agentAccess`): the server answers what the member may do. It
 * reads the member's team access itself, as the skill builder's tab does, and mounts the
 * console's dialogs at the document's top. Under 820 px it is the full-screen sheet with **Back
 * to chat**.
 */
export function AgentBuilderTab({
  teamId,
  agentId,
  titleId,
  onTitle,
  onClose,
  ask,
  sheet,
  loadAccess = fetchTeamAccess,
}: {
  readonly teamId: string;
  readonly agentId: string;
  readonly titleId: string;
  readonly onTitle: (title: string) => void;
  readonly onClose: () => void;
  readonly ask?: ((text: string) => boolean) | undefined;
  readonly sheet?: SheetState | undefined;
  readonly loadAccess?: () => Promise<ApiResult<TeamAccess>>;
}) {
  useEffect(() => void ensureConsolePortal(), []);
  const access = useBuilderAccess(teamId, loadAccess);
  const frame = useMemo<ColumnFrame>(
    () => ({ titleId, onTitle, onClose, ask, sheet }),
    [titleId, onTitle, onClose, ask, sheet],
  );
  if (access.status !== "ready")
    return <ColumnFallback frame={frame} error={access.status === "error" ? access.error : null} />;
  return (
    <ConsoleAccessContext.Provider value={access.access}>
      <AgentBuilderPage key={agentId} agentId={agentId} column={frame} />
    </ConsoleAccessContext.Provider>
  );
}
