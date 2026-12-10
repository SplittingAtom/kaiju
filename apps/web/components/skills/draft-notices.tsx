"use client";

import type { SaveStatus } from "./draft-editor-model";
import type { DraftEditor, HeldReplacement } from "./use-draft-editor";
import { Button, Notice } from "../ui/console";
import { ErrorNotice } from "../admin/error-notice";

export const STATUS_TEXT: Readonly<Record<SaveStatus, string>> = {
  saved: "All changes saved.",
  held: "Saved. The agent is working on this draft: your changes apply when its turn ends.",
  pending: "Unsaved changes…",
  saving: "Saving…",
  error: "Your latest change isn't saved.",
  conflict: "Not saved: someone else changed this draft.",
};

/** "Your held edit of SKILL.md replaced your earlier one (held at 10:42)." (KOBE-963) */
export function replacedText(r: HeldReplacement, viewerId: string): string {
  const at = new Date(r.queuedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const whose = r.authorUserId === viewerId ? "your earlier one" : "a co-editor's held edit";
  return `Your held edit of ${r.path} replaced ${whose} (held at ${at}). Only the newest edit of a file waits for the agent's turn to end.`;
}

/**
 * Where a draft's edits stand (KOBE-321, KOBE-961, KOBE-963), for the Workbench page and the
 * builder beside the chat: the save status, an agent turn holding the draft (edits are saved and
 * apply when it ends, SB-10), a held edit that replaced an earlier one, and a revision conflict.
 */
export function DraftNotices({
  editor,
  viewerId,
}: {
  readonly editor: DraftEditor;
  readonly viewerId: string;
}) {
  return (
    <>
      <p className="m-0 mb-3 text-sm text-console-muted" role="status">
        {STATUS_TEXT[editor.status]}
      </p>
      {editor.agentTurn && editor.status !== "held" && (
        <Notice tone="info">
          <p>
            The agent is working on this draft. Your edits are saved and apply when its turn ends.
          </p>
        </Notice>
      )}
      {editor.replacedHeld && (
        <Notice tone="warn">
          <p>{replacedText(editor.replacedHeld, viewerId)}</p>
          <Button size="sm" variant="ghost" onClick={editor.dismissReplaced}>
            Dismiss
          </Button>
        </Notice>
      )}
      {editor.status === "conflict" && (
        <Notice tone="error">
          <p>{editor.error?.message} Copy anything you want to keep, then reload.</p>
          <Button size="sm" onClick={() => window.location.reload()}>
            Reload the draft
          </Button>
        </Notice>
      )}
      {editor.status === "error" && editor.error && <ErrorNotice error={editor.error} />}
    </>
  );
}
