"use client";

import { useEffect, useState } from "react";
import { fetchTeamAccess } from "../../../lib/admin/api/access";
import type { TeamAccess } from "../../../lib/admin/nav/types";
import type { ApiError, ApiResult } from "../../../lib/api/client";
import { ensureConsolePortal } from "../../ui/chat-portal";
import { ConsoleAccessContext } from "../../admin/console-context";
import { ErrorNotice } from "../../admin/error-notice";
import { Button } from "../../ui/console";
import { useDraftEditor } from "../use-draft-editor";
import { BuilderBody } from "./builder-body";
import type { Ask } from "./ask-kaiju";

type Access =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly access: TeamAccess };

/** The member's access in the active team, as the server says (the Workbench's own rules). */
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
 * The skill builder beside the chat (KOBE-963, spec docs/specs/skill-builder.md §6.3, SB-12): a
 * Workbench draft in the artifact column, with the Workbench's own editors and rights (SB-15: the
 * author's drafts; shared ones for their co-editors; team versions through review). The full
 * Workbench page stays the wide view of the same draft. It reads the member's team access itself,
 * since the console's components check it, and mounts the console's dialogs at the document's top.
 */
export function SkillBuilderTab({
  teamId,
  draftId,
  titleId,
  onTitle,
  onClose,
  ask,
  loadAccess = fetchTeamAccess,
}: {
  readonly teamId: string;
  readonly draftId: string;
  /** The tab panel's heading id (the column is labelled by it). */
  readonly titleId: string;
  /** The draft's name, for the tab. */
  readonly onTitle: (title: string) => void;
  /** Closes this tab (the draft was deleted, or is gone). */
  readonly onClose: () => void;
  /**
   * Puts a request in the conversation's composer (KOBE-964: select and ask, improve from
   * failures); false when it took nothing. Absent: those actions are not offered.
   */
  readonly ask?: Ask | undefined;
  readonly loadAccess?: () => Promise<ApiResult<TeamAccess>>;
}) {
  useEffect(() => void ensureConsolePortal(), []);
  const access = useBuilderAccess(teamId, loadAccess);
  if (access.status !== "ready")
    return (
      <div className="p-3">
        <h2 id={titleId} className="m-0 mb-2 text-base font-semibold">
          Skill draft
        </h2>
        {access.status === "loading" ? (
          <p role="status">Loading the draft…</p>
        ) : (
          <ErrorNotice error={access.error} />
        )}
      </div>
    );
  return (
    <ConsoleAccessContext.Provider value={access.access}>
      <BuilderLoad
        teamId={teamId}
        draftId={draftId}
        titleId={titleId}
        onTitle={onTitle}
        onClose={onClose}
        ask={ask}
      />
    </ConsoleAccessContext.Provider>
  );
}

function BuilderLoad({
  teamId,
  draftId,
  titleId,
  onTitle,
  onClose,
  ask,
}: {
  readonly teamId: string;
  readonly draftId: string;
  readonly titleId: string;
  readonly onTitle: (title: string) => void;
  readonly onClose: () => void;
  readonly ask?: Ask | undefined;
}) {
  const load = useDraftEditor(teamId, draftId);
  const name = load.status === "ready" ? load.editor.draft.name : null;
  useEffect(() => {
    if (name !== null) onTitle(name);
  }, [name, onTitle]);
  if (load.status === "ready")
    return <BuilderBody editor={load.editor} titleId={titleId} onClose={onClose} ask={ask} />;
  return (
    <div className="p-3">
      <h2 id={titleId} className="m-0 mb-2 text-base font-semibold">
        Skill draft
      </h2>
      {load.status === "loading" ? (
        <p role="status">Loading the draft…</p>
      ) : (
        <>
          <ErrorNotice
            error={
              load.error.status === 404
                ? {
                    ...load.error,
                    message: "This draft was deleted, or is no longer shared with you.",
                  }
                : load.error
            }
          />
          <Button size="sm" className="mt-2" onClick={onClose}>
            Close this tab
          </Button>
        </>
      )}
    </div>
  );
}
