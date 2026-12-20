"use client";

import { useEffect, useState } from "react";
import type { AgentDetail } from "../../../../lib/admin/api/team/agent-builder";
import type { ApiError } from "../../../../lib/api/client";
import {
  readAgentDraftRevision,
  restoreAgentDraftRevision,
  undoAgentDraft,
  type AgentDraftRevision,
  type DraftTarget,
  type RevisionAuthor,
} from "../../../../lib/agents/draft-api";
import { draftDiff, fieldLabel, type FieldDiff } from "../../../../lib/agents/draft-diff";
import { Button, Section, eventTrigger, useConfirm } from "../../../ui/console";
import { ErrorNotice } from "../../error-notice";
import type { AgentDraftView } from "./use-agent-draft";

export const UNDO_WAITS = "Undo is available when the agent's turn ends.";

const when = (at: string) =>
  new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

/** Who made a revision: you, a co-editor, or Kaiju (whose agent, when not yours). */
export function authorText(author: RevisionAuthor, viewerId: string): string {
  const mine = author.userId === viewerId;
  if (author.kind === "agent") return mine ? "Kaiju" : `Kaiju (${author.name ?? "a member"}'s)`;
  return mine ? "You" : (author.name ?? "A member");
}

const ROW_STYLE = {
  same: "",
  removed: "bg-[var(--kaiju-diff-deleted-bg)] line-through",
  added: "bg-[var(--kaiju-diff-added-bg)]",
} as const;
const ROW_WORD = { same: "", removed: "removed: ", added: "added: " } as const;

/** One field's change: text as line rows, lists as entries; "added" / "removed" in words. */
function FieldChange({ diff }: { readonly diff: FieldDiff }) {
  return (
    <div>
      <p className="m-0 text-sm font-semibold">{diff.label}</p>
      {diff.kind === "list" ? (
        <ul className="m-0 ps-5 text-sm">
          {diff.added.map((x) => (
            <li key={`+${x}`} className={ROW_STYLE.added}>
              added: <code>{x}</code>
            </li>
          ))}
          {diff.removed.map((x) => (
            <li key={`-${x}`} className={ROW_STYLE.removed}>
              removed: <code>{x}</code>
            </li>
          ))}
          {diff.added.length + diff.removed.length === 0 && <li>Reordered.</li>}
        </ul>
      ) : (
        <pre
          role="region"
          aria-label={`Changes to ${diff.label}`}
          tabIndex={0}
          className="m-0 max-h-80 overflow-auto rounded-md border p-1 font-mono text-xs whitespace-pre-wrap"
        >
          {diff.rows.map((row, i) => (
            <div key={i} data-diff={row.kind} className={ROW_STYLE[row.kind]}>
              <span className="sr-only">{ROW_WORD[row.kind]}</span>
              <span aria-hidden="true">
                {row.kind === "added" ? "+ " : row.kind === "removed" ? "- " : "  "}
              </span>
              {row.text}
            </div>
          ))}
        </pre>
      )}
    </div>
  );
}

type DiffState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly diffs: readonly FieldDiff[]; readonly first: boolean };

/** What revision `rev` changed against the kept revision before it (`before`, if any). */
export function RevisionChanges({
  target,
  revision,
  before,
}: {
  readonly target: DraftTarget;
  readonly revision: Pick<AgentDraftRevision, "rev" | "fields">;
  readonly before: number | null;
}) {
  const [state, setState] = useState<DiffState>({ status: "loading" });
  const fields = revision.fields.join(",");
  useEffect(() => {
    let live = true;
    void (async () => {
      const after = await readAgentDraftRevision(target, revision.rev);
      const prior = before === null ? null : await readAgentDraftRevision(target, before);
      if (!live) return;
      if (!after.ok) return setState({ status: "error", error: after.error });
      if (prior && !prior.ok) return setState({ status: "error", error: prior.error });
      setState({
        status: "ready",
        diffs: draftDiff(prior?.data ?? null, after.data, fields === "" ? [] : fields.split(",")),
        first: before === null,
      });
    })();
    return () => {
      live = false;
    };
  }, [target, revision.rev, before, fields]);
  if (state.status === "loading") return <p role="status">Loading the changes…</p>;
  if (state.status === "error") return <ErrorNotice error={state.error} />;
  if (state.diffs.length === 0) return <p className="m-0 text-sm">No field changed.</p>;
  return (
    <div className="flex flex-col gap-2">
      {state.first && (
        <p className="m-0 text-sm text-console-muted">
          The oldest revision kept: shown against an empty draft.
        </p>
      )}
      {state.diffs.map((d) => (
        <FieldChange key={d.field} diff={d} />
      ))}
    </div>
  );
}

/**
 * The draft's revisions (KOBE-1031, spec 5.2, AB-2): newest first, who made each (you, a
 * co-editor or Kaiju), when, its summary and the fields it changed; each one's changes on request;
 * **Undo last change** and **Restore** (any kept revision), both as a new revision and both
 * waiting while an agent turn holds the draft or the form has unsaved edits. Member edits held for
 * that turn are listed with whose they are.
 */
export function DraftRevisions({
  target,
  draft,
  agent,
  viewerId,
  dirty,
  onAgent,
}: {
  readonly target: DraftTarget;
  readonly draft: AgentDraftView;
  readonly agent: AgentDetail;
  readonly viewerId: string;
  /** The form has unsaved edits: putting a revision back waits. */
  readonly dirty: boolean;
  readonly onAgent: (agent: AgentDetail, notice: string) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<ApiError | null>(null);
  const [confirm, confirmDialog] = useConfirm();
  const data = draft.data;
  const revisions = data?.revisions ?? [];
  const queued = (data?.held ?? []).filter((h) => h.kind === "queued");
  const waiting = draft.live?.agent_turn ?? data?.agentTurn ?? false;
  const blocked = busy || waiting || dirty;

  const putBack = async (to: number | "undo") => {
    setBusy(true);
    setFailed(null);
    try {
      const res =
        to === "undo"
          ? await undoAgentDraft(target, agent)
          : await restoreAgentDraftRevision(target, agent, to);
      if (res.ok) onAgent(res.data.agent, `Put back revision ${res.data.restoredFrom}.`);
      else setFailed(res.error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section id="draft-revisions-title" title="Revisions">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={blocked || revisions.length < 2}
          title={waiting ? UNDO_WAITS : undefined}
          onClick={() => void putBack("undo")}
        >
          Undo last change
        </Button>
        {dirty && (
          <span className="text-sm text-console-muted">
            Save or discard your edits to undo or restore.
          </span>
        )}
      </div>
      {waiting && <p className="m-0 mt-1 text-sm">{UNDO_WAITS} Restore waits too.</p>}
      {failed && <ErrorNotice error={failed} />}
      {draft.error && <ErrorNotice error={draft.error} />}
      {queued.length > 0 && (
        <div className="mt-2">
          <p className="m-0 text-sm font-semibold">Held until the agent&apos;s turn ends</p>
          <ul className="m-0 ps-5 text-sm">
            {queued.map((q) => (
              <li key={q.field}>
                {fieldLabel(q.field)}, by{" "}
                {q.author.userId === viewerId ? "you" : (q.author.name ?? "a member")} at{" "}
                {when(q.at)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {data === null && draft.error === null && <p role="status">Loading the revisions…</p>}
      {data !== null && revisions.length === 0 && (
        <p className="m-0 mt-2 text-sm text-console-muted">No revisions kept yet.</p>
      )}
      <ol
        className="m-0 mt-2 flex list-none flex-col gap-2 p-0"
        aria-label="Revisions, newest first"
      >
        {revisions.map((r, i) => {
          const showing = open === r.rev;
          const before = revisions[i + 1]?.rev ?? null;
          return (
            <li key={r.rev} className="rounded-md border border-console-border p-2">
              <p className="m-0 text-sm font-semibold">{r.summary}</p>
              <p className="m-0 text-xs text-console-muted">
                Revision {r.rev} · {authorText(r.author, viewerId)} · {when(r.at)}
                {r.fields.length > 0 && ` · ${r.fields.map(fieldLabel).join(", ")}`}
                {r.restoredFrom !== null && ` · put back revision ${r.restoredFrom}`}
                {r.squashed > 0 && ` · includes ${r.squashed} older revisions`}
              </p>
              <div className="mt-1 flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={showing}
                  aria-label={`${showing ? "Hide changes" : "Show changes"}: revision ${r.rev}`}
                  onClick={() => setOpen(showing ? null : r.rev)}
                >
                  {showing ? "Hide changes" : "Show changes"}
                </Button>
                {i > 0 && (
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
                            "The draft goes back to this revision, as a new revision. Nothing is lost: History keeps the current one.",
                          confirmLabel: "Restore",
                        },
                        eventTrigger(e),
                      );
                      if (ok) await putBack(r.rev);
                    }}
                  >
                    Restore
                  </Button>
                )}
              </div>
              {showing && (
                <div className="mt-2">
                  <RevisionChanges target={target} revision={r} before={before} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {confirmDialog}
    </Section>
  );
}
