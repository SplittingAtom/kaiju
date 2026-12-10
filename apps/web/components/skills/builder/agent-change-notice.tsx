"use client";

import { useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import { useTeamAccess } from "../../admin/console-context";
import { ErrorNotice } from "../../admin/error-notice";
import { Button, Notice } from "../../ui/console";
import type { DraftEditor } from "../use-draft-editor";
import { RevisionDiff } from "./revision-diff";

export const UNDO_WAITS = "Undo is available when the agent's turn ends.";

/**
 * The agent's newest change, live (KOBE-963, spec SB-9): when the draft's newest revision is an
 * agent's, the builder says so with its summary, the red/green diff on request and Undo (which
 * puts back the revision before it; refused while the agent's turn still holds the draft). It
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
  if (revision === null || revision.author.kind !== "agent" || dismissed === revision.rev)
    return null;
  const whose =
    revision.author.user_id === viewerId
      ? "Kaiju"
      : `Kaiju (${revision.author.name ?? "a member"}'s agent)`;
  const at = new Date(revision.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const undo = async () => {
    setBusy(true);
    setError(await (editor.putBack?.("undo") ?? Promise.resolve(null)));
    setBusy(false);
  };
  return (
    <Notice tone="info">
      <p aria-live="polite">
        {whose} changed this draft at {at}: {revision.summary}
      </p>
      <div className="mt-1 flex flex-wrap gap-2">
        <Button
          size="sm"
          aria-expanded={open === revision.rev}
          onClick={() => setOpen(open === revision.rev ? null : revision.rev)}
        >
          {open === revision.rev ? "Hide changes" : "Show changes"}
        </Button>
        {editor.putBack && (
          <Button
            size="sm"
            disabled={busy || editor.agentTurn}
            title={editor.agentTurn ? UNDO_WAITS : undefined}
            onClick={() => void undo()}
          >
            Undo
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => onShow(revision.rev)}>
          History
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setDismissed(revision.rev)}>
          Dismiss
        </Button>
      </div>
      {editor.agentTurn && <p className="m-0 mt-1 text-sm">{UNDO_WAITS}</p>}
      {error && <ErrorNotice error={error} />}
      {open === revision.rev && (
        <div className="mt-2">
          <RevisionDiff teamId={teamId} draftId={editor.draft.id} rev={revision.rev} />
        </div>
      )}
    </Notice>
  );
}
