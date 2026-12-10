"use client";

import { useEffect, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import { authorLabel, listRevisions, type DraftRevisions } from "../../../lib/skills/revisions-api";
import { useTeamAccess } from "../../admin/console-context";
import { ErrorNotice } from "../../admin/error-notice";
import { Button, eventTrigger, useConfirm } from "../../ui/console";
import type { DraftEditor } from "../use-draft-editor";
import { UNDO_WAITS } from "./agent-change-notice";
import { ActionError, unsaved } from "./action-error";
import { RevisionDiff } from "./revision-diff";

const when = (at: string) =>
  new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

/** The draft's kept revisions and held edits, read again whenever the draft moves on. */
function useRevisions(teamId: string, editor: DraftEditor) {
  const [state, setState] = useState<{
    readonly data: DraftRevisions | null;
    readonly error: ApiError | null;
  } | null>(null);
  const { id, rev } = editor.draft;
  const { queuedEdits } = editor;
  useEffect(() => {
    let live = true;
    void listRevisions(teamId, id).then((res) => {
      if (!live) return;
      setState((prev) =>
        res.ok ? { data: res.data, error: null } : { data: prev?.data ?? null, error: res.error },
      );
    });
    return () => {
      live = false;
    };
  }, [teamId, id, rev, queuedEdits]);
  return state;
}

/**
 * History (KOBE-963, spec SB-9, SB-D4): every kept revision, newest first, with who made it (you,
 * a co-editor, or Kaiju for the member whose agent it was), when and its summary; each one's
 * changes as a diff; Undo (the newest change) and Restore (any kept revision, as a new revision).
 * Both wait while an agent turn holds the draft. Builder edits held for that turn are listed with
 * whose they are.
 */
export function BuilderHistory({
  editor,
  shownRev,
  onShowRev,
}: {
  readonly editor: DraftEditor;
  /** The revision whose changes are open (from the agent-change notice), or null. */
  readonly shownRev: number | null;
  readonly onShowRev: (rev: number | null) => void;
}) {
  const access = useTeamAccess();
  const teamId = access.team.id;
  const state = useRevisions(teamId, editor);
  const [busy, setBusy] = useState(false);
  // Which action failed ("undo" or the revision restored), shown by its button (review L6).
  const [failed, setFailed] = useState<{
    readonly at: number | "undo";
    readonly error: ApiError;
  } | null>(null);
  const [confirm, confirmDialog] = useConfirm();
  const putBack = editor.putBack;
  const waiting = editor.agentTurn;

  const data = state?.data ?? null;
  const run = async (to: number | "undo") => {
    if (!putBack || !data) return;
    setBusy(true);
    setFailed(null);
    try {
      // As of the draft revision this list was read at (review H1).
      const error = await putBack(to, data.draft.rev);
      if (error) setFailed({ at: to, error });
    } finally {
      setBusy(false);
    }
  };
  const blocked = busy || waiting || unsaved(editor.status);
  const revisions = data?.revisions ?? [];
  const head = revisions[0];

  return (
    <section aria-labelledby="builder-history-heading" className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="builder-history-heading" className="m-0 flex-1 text-sm font-semibold">
          Revisions
        </h3>
        {putBack && (
          <Button
            size="sm"
            disabled={blocked || revisions.length < 2}
            title={waiting ? UNDO_WAITS : undefined}
            onClick={() => void run("undo")}
          >
            Undo last change
          </Button>
        )}
      </div>
      {failed?.at === "undo" && <ActionError error={failed.error} />}
      {waiting && <p className="m-0 text-sm">{UNDO_WAITS} Restore waits too.</p>}
      {state?.error && <ErrorNotice error={state.error} />}
      {data && data.queued.length > 0 && (
        <div>
          <p className="m-0 text-sm font-semibold">Held until the agent&apos;s turn ends</p>
          <ul className="m-0 ps-5 text-sm">
            {data.queued.map((q) => (
              <li key={q.path}>
                {q.deleted ? "Delete" : "Edit"} {q.path}, by{" "}
                {q.author.userId === access.user.id ? "you" : (q.author.name ?? "a member")} at{" "}
                {when(q.queuedAt)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {state === null && <p role="status">Loading the revisions…</p>}
      <ol className="m-0 flex list-none flex-col gap-2 p-0" aria-label="Revisions, newest first">
        {revisions.map((r) => {
          const showing = shownRev === r.rev;
          return (
            <li key={r.rev} className="rounded-md border border-console-border p-2">
              <p className="m-0 text-sm">
                <span className="font-semibold">{r.summary}</span>
              </p>
              <p className="m-0 text-xs text-console-muted">
                Revision {r.rev} · {authorLabel(r.author, access.user.id)} · {when(r.at)}
                {r.restoredFrom !== null && ` · put back revision ${r.restoredFrom}`}
                {r.squashed > 0 && ` · includes ${r.squashed} older revisions`}
              </p>
              <div className="mt-1 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={showing}
                  aria-label={`${showing ? "Hide changes" : "Show changes"}: revision ${r.rev}`}
                  onClick={() => onShowRev(showing ? null : r.rev)}
                >
                  {showing ? "Hide changes" : "Show changes"}
                </Button>
                {putBack && r !== head && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={blocked}
                    aria-label={`Restore revision ${r.rev}`}
                    onClick={async (e) => {
                      const ok = await confirm(
                        {
                          title: `Restore revision ${r.rev}?`,
                          description:
                            "The draft's files go back to this revision, as a new revision. Nothing is lost: History keeps the current one.",
                          confirmLabel: "Restore",
                        },
                        eventTrigger(e),
                      );
                      if (ok) await run(r.rev);
                    }}
                  >
                    Restore
                  </Button>
                )}
              </div>
              {failed?.at === r.rev && <ActionError error={failed.error} />}
              {showing && (
                <div className="mt-2">
                  <RevisionDiff
                    teamId={teamId}
                    draftId={editor.draft.id}
                    rev={r.rev}
                    revisions={revisions}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {confirmDialog}
    </section>
  );
}
