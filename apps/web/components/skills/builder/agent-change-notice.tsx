"use client";

import { useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import { useTeamAccess } from "../../admin/console-context";
import { Button, Notice } from "../../ui/console";
import type { DraftEditor } from "../use-draft-editor";
import { ActionError, unsaved } from "./action-error";
import { RevisionDiff } from "./revision-diff";

export const UNDO_WAITS = "Undo is available when the agent's turn ends.";

/**
 * The agent's newest change, live (KOBE-963, spec SB-9): when the draft's newest revision is an
 * agent's, the builder says so with its summary, the red/green diff on request and Undo (which
 * puts back the revision before it, as of the draft revision the stream showed it at; waits while
 * the agent's turn holds the draft or the member's edits are unsaved). It
 * updates as the change stream reports new revisions; dismissed, it stays away for that revision.
 */
export function AgentChangeNotice({
  editor,
  viewerId,
  onShow,
}: {
  readonly editor: DraftEditor;
  readonly viewerId: string;
  /** Opens the revision in History. */
  readonly onShow: (rev: number) => void;
}) {
  const teamId = useTeamAccess().team.id;
  const [open, setOpen] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const revision = editor.revision;
  const shown =
    revision !== null && revision.author.kind === "agent" && dismissed !== revision.rev
      ? revision
      : null;
  const whose =
    shown === null || shown.author.user_id === viewerId
      ? "Kaiju"
      : `Kaiju (${shown.author.name ?? "a member"}'s agent)`;
  const at =
    shown === null
      ? ""
      : new Date(shown.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const text = shown === null ? "" : `${whose} changed this draft at ${at}: ${shown.summary}`;
  const liveRev = editor.liveRev;
  const undo = async () => {
    if (!editor.putBack || liveRev === null) return;
    setBusy(true);
    try {
      // As of the revision the stream showed (review H1): a draft that moved on is refused.
      setError(await editor.putBack("undo", liveRev));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {/* Always mounted (review L5): screen readers hear each new change as its text updates. */}
      <p aria-live="polite" className="sr-only">
        {text}
      </p>
      {shown && (
        <Notice tone="info">
          <p>{text}</p>
          <div className="mt-1 flex flex-wrap gap-2">
            <Button
              size="sm"
              aria-expanded={open === shown.rev}
              onClick={() => setOpen(open === shown.rev ? null : shown.rev)}
            >
              {open === shown.rev ? "Hide changes" : "Show changes"}
            </Button>
            {editor.putBack && (
              <Button
                size="sm"
                disabled={busy || editor.agentTurn || unsaved(editor.status) || liveRev === null}
                title={editor.agentTurn ? UNDO_WAITS : undefined}
                onClick={() => void undo()}
              >
                Undo
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => onShow(shown.rev)}>
              History
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDismissed(shown.rev)}>
              Dismiss
            </Button>
          </div>
          {error && <ActionError error={error} />}
          {editor.agentTurn && <p className="m-0 mt-1 text-sm">{UNDO_WAITS}</p>}
          {open === shown.rev && (
            <div className="mt-2">
              <RevisionDiff teamId={teamId} draftId={editor.draft.id} rev={shown.rev} />
            </div>
          )}
        </Notice>
      )}
    </>
  );
}
