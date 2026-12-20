"use client";

import { useState } from "react";
import type { DraftTarget } from "../../../../lib/agents/draft-api";
import type { AgentDraftLiveRevision } from "../../../../lib/agents/draft-changes";
import { fieldLabel } from "../../../../lib/agents/draft-diff";
import { Button, Notice } from "../../../ui/console";
import { RevisionChanges, UNDO_WAITS } from "./draft-history";

/**
 * "Kaiju changed Instructions", "Dana changed Starters" (KOBE-1031, spec 5.2): the newest
 * revision when it is not your own edit in this editor, or null.
 */
export function authorNoticeText(
  revision: AgentDraftLiveRevision | null,
  viewerId: string,
): string | null {
  if (!revision) return null;
  const { author } = revision;
  if (author.kind === "member" && author.user_id === viewerId) return null;
  const who =
    author.kind === "agent"
      ? author.user_id === viewerId
        ? "Kaiju"
        : `Kaiju (${author.name ?? "a member"}'s)`
      : (author.name ?? "A member");
  const what =
    revision.fields.length > 0 ? revision.fields.map(fieldLabel).join(", ") : "the draft";
  return `${who} changed ${what}: ${revision.summary}`;
}

/**
 * The newest change by someone else or by Kaiju, live, above the sections: its summary, the
 * changes on request and, for Kaiju's, **Undo** (as in History). Dismissed, it stays away for
 * that revision.
 */
export function AuthorNotice({
  target,
  revision,
  viewerId,
  agentTurn,
  canUndo,
  onUndo,
}: {
  readonly target: DraftTarget;
  readonly revision: AgentDraftLiveRevision | null;
  readonly viewerId: string;
  readonly agentTurn: boolean;
  /** Undo needs a saved form and an earlier revision. */
  readonly canUndo: boolean;
  readonly onUndo: () => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const text = authorNoticeText(revision, viewerId);
  if (!revision || text === null || dismissed === revision.rev) return null;
  const showing = open === revision.rev;
  return (
    <Notice tone="info">
      <p>{text}</p>
      <div className="mt-1 flex flex-wrap gap-2">
        <Button
          size="sm"
          aria-expanded={showing}
          onClick={() => setOpen(showing ? null : revision.rev)}
        >
          {showing ? "Hide changes" : "Show changes"}
        </Button>
        {revision.author.kind === "agent" && (
          <Button
            size="sm"
            disabled={agentTurn || !canUndo}
            title={agentTurn ? UNDO_WAITS : undefined}
            onClick={onUndo}
          >
            Undo
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => setDismissed(revision.rev)}>
          Dismiss
        </Button>
      </div>
      {agentTurn && revision.author.kind === "agent" && (
        <p className="m-0 mt-1 text-sm">{UNDO_WAITS}</p>
      )}
      {showing && (
        <div className="mt-2">
          <RevisionChanges
            target={target}
            revision={revision}
            before={revision.rev > 1 ? revision.rev - 1 : null}
          />
        </div>
      )}
    </Notice>
  );
}
