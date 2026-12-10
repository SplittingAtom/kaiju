"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ApiError } from "../../../lib/api/client";
import { displayRows, lineDiff, type DiffRow } from "../../../lib/files/line-diff";
import {
  changedFiles,
  listRevisions,
  readRevisionText,
  type DraftRevision,
  type FileChange,
} from "../../../lib/skills/revisions-api";
import { ErrorNotice } from "../../admin/error-notice";

const ROW_STYLE = {
  same: "",
  removed: "bg-[var(--kaiju-diff-deleted-bg)] line-through",
  added: "bg-[var(--kaiju-diff-added-bg)]",
} as const;
const ROW_MARK = { same: "  ", removed: "- ", added: "+ " } as const;

type FileDiff =
  | { readonly change: FileChange; readonly rows: readonly DiffRow[] }
  | { readonly change: FileChange; readonly rows: null };

type State =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly diffs: readonly FileDiff[]; readonly first: boolean };

async function textAt(teamId: string, draftId: string, rev: number | undefined, path: string) {
  if (rev === undefined) return "";
  const res = await readRevisionText(teamId, draftId, rev, path);
  return res.ok ? res.data : null;
}

/** Each changed file of `rev` against the revision before it, as line rows (null: no text). */
async function diffOf(
  teamId: string,
  draftId: string,
  revisions: readonly DraftRevision[],
  rev: number,
): Promise<State> {
  const at = revisions.findIndex((r) => r.rev === rev);
  const after = revisions[at];
  if (!after) return { status: "ready", diffs: [], first: false };
  const before = revisions[at + 1];
  const diffs: FileDiff[] = [];
  for (const change of changedFiles(before?.files, after.files)) {
    const old =
      change.kind === "added" ? "" : await textAt(teamId, draftId, before?.rev, change.path);
    const now = change.kind === "deleted" ? "" : await textAt(teamId, draftId, rev, change.path);
    diffs.push({ change, rows: old === null || now === null ? null : lineDiff(old, now) });
  }
  return { status: "ready", diffs, first: before === undefined };
}

/** The compared pair's revisions and file hashes, or "" when the caller gives no list. */
function pairKey(revisions: readonly DraftRevision[] | undefined, rev: number): string {
  if (!revisions) return "";
  const at = revisions.findIndex((r) => r.rev === rev);
  return revisions
    .slice(Math.max(at, 0), at + 2)
    .map((r) => `${r.rev}:${r.files.map((f) => `${f.path}=${f.sha256}`).join(",")}`)
    .join("|");
}

const KIND_TEXT: Readonly<Record<FileChange["kind"], string>> = {
  added: "added",
  edited: "changed",
  deleted: "deleted",
};

/**
 * What one revision changed (KOBE-963, spec SB-9): each file added, changed or deleted against the
 * kept revision before it, as a red/green line diff (removed lines struck through, added lines
 * marked; long unchanged runs folded). Binary files are named only.
 */
export function RevisionDiff({
  teamId,
  draftId,
  rev,
  revisions,
}: {
  readonly teamId: string;
  readonly draftId: string;
  readonly rev: number;
  /** The kept revisions when the caller has them; else they are read. */
  readonly revisions?: readonly DraftRevision[] | undefined;
}) {
  const [state, setState] = useState<State>({ status: "loading" });
  // Only the two revisions compared matter (review L7): a newer revision elsewhere in the list
  // neither reloads nor flickers this diff.
  const pair = useMemo(() => pairKey(revisions, rev), [revisions, rev]);
  const list = useRef(revisions);
  list.current = revisions;
  useEffect(() => {
    let live = true;
    const run = async (): Promise<State> => {
      const known = list.current;
      if (known) return diffOf(teamId, draftId, known, rev);
      const res = await listRevisions(teamId, draftId);
      return res.ok
        ? diffOf(teamId, draftId, res.data.revisions, rev)
        : { status: "error", error: res.error };
    };
    void run().then((s) => {
      if (live) setState(s);
    });
    return () => {
      live = false;
    };
  }, [teamId, draftId, rev, pair]);

  if (state.status === "loading") return <p role="status">Loading the changes…</p>;
  if (state.status === "error") return <ErrorNotice error={state.error} />;
  if (state.diffs.length === 0) return <p className="m-0 text-sm">No file changed.</p>;
  return (
    <div className="flex flex-col gap-2">
      {state.first && (
        <p className="m-0 text-sm text-console-muted">
          The oldest revision kept: shown against an empty draft.
        </p>
      )}
      {state.diffs.map(({ change, rows }) => (
        <div key={change.path}>
          <p className="m-0 text-sm font-semibold">
            {change.path} <span className="font-normal">({KIND_TEXT[change.kind]})</span>
          </p>
          {rows === null ? (
            <p className="m-0 text-sm text-console-muted">A binary file: not shown.</p>
          ) : (
            <pre
              role="region"
              aria-label={`Changes to ${change.path}`}
              tabIndex={0}
              className="m-0 max-h-80 overflow-auto rounded-md border p-1 font-mono text-xs"
            >
              {displayRows(rows).map((row, i) =>
                row.kind === "skipped" || row.kind === "more" ? (
                  <div key={i} data-diff-gap={row.kind} className="italic">
                    {"⋯ "}
                    {row.count.toLocaleString("en")}
                    {row.kind === "skipped" ? " unchanged lines" : " more lines not shown"}
                  </div>
                ) : (
                  <div key={i} data-diff={row.kind} className={ROW_STYLE[row.kind]}>
                    {ROW_MARK[row.kind]}
                    {row.text}
                  </div>
                ),
              )}
            </pre>
          )}
        </div>
      ))}
    </div>
  );
}
