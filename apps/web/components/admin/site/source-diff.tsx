"use client";

import { useMemo, useState } from "react";
import { lineDiff, reviewRows, type DiffRow } from "../../../lib/apps/line-diff";
import { Button } from "../../ui/console";

const DIFF_MARK = { same: " ", removed: "-", added: "+" } as const;
/** Rows rendered per page; more are added with a button (KOBE-886), so every change is reachable. */
export const DIFF_PAGE_ROWS = 2000;
/** Characters of one line rendered at a time in "Show full line", so a 3 MiB line cannot freeze the page. */
export const FULL_LINE_CHUNK = 20_000;

type LineRow = Exclude<DiffRow, { kind: "gap" }>;

const TONE = {
  added: "block text-console-success",
  removed: "block text-console-danger",
  same: "block",
} as const;

/** One long line, a chunk at a time, starting where the window was. */
function FullLine({ row, onClose }: { readonly row: LineRow; readonly onClose: () => void }) {
  const full = row.full ?? row.text;
  const [from, setFrom] = useState(row.start ?? 0);
  const to = Math.min(full.length, from + FULL_LINE_CHUNK);
  return (
    <span className={TONE[row.kind]}>
      <span className="block text-console-muted">
        {`${DIFF_MARK[row.kind]} characters ${from + 1}–${to} of ${full.length} (shown ${FULL_LINE_CHUNK.toLocaleString("en-US")} at a time)`}
      </span>
      <span className="block break-all whitespace-pre-wrap">
        {from > 0 ? "…" : ""}
        {full.slice(from, to)}
        {to < full.length ? "…" : ""}
      </span>
      <span className="flex gap-2">
        <Button
          size="sm"
          disabled={from === 0}
          onClick={() => setFrom(Math.max(0, from - FULL_LINE_CHUNK))}
        >
          Earlier characters
        </Button>
        <Button
          size="sm"
          disabled={to >= full.length}
          onClick={() => setFrom(from + FULL_LINE_CHUNK)}
        >
          Later characters
        </Button>
        <Button size="sm" onClick={onClose}>
          Back to the window
        </Button>
      </span>
    </span>
  );
}

function Line({ row }: { readonly row: LineRow }) {
  const [full, setFull] = useState(false);
  if (full) return <FullLine row={row} onClose={() => setFull(false)} />;
  const cut = row.full !== undefined;
  return (
    <span className={TONE[row.kind]}>
      {DIFF_MARK[row.kind]} {row.start ? `… ${row.start} characters hidden … ` : ""}
      {row.text}
      {row.more ? ` … ${row.more} more characters` : ""}
      {cut ? (
        <>
          {" "}
          <Button size="sm" onClick={() => setFull(true)}>
            Show full line
          </Button>
        </>
      ) : null}
    </span>
  );
}

/**
 * The review of a template's source change (KOBE-434, KOBE-884, KOBE-886): a line diff as escaped
 * text. Unchanged runs collapse, a long line shows a window around its first differing character
 * with its offset, and rows are paged, so any change is reachable and the page stays responsive.
 */
export function SourceDiff({
  uri,
  approved,
  live,
}: {
  readonly uri: string;
  readonly approved: string;
  readonly live: string;
}) {
  const rows = useMemo(() => reviewRows(lineDiff(approved, live)), [approved, live]);
  const [pages, setPages] = useState(1);
  const shown = rows.slice(0, pages * DIFF_PAGE_ROWS);
  return (
    <div className="mt-2">
      <pre
        aria-label={`Source changes of ${uri}`}
        className="m-0 max-h-96 overflow-auto rounded-md border border-console-border bg-console-panel p-2 text-xs"
      >
        {shown.map((r, i) =>
          r.kind === "gap" ? (
            <span key={i} className="block text-console-muted">
              {`⋯ ${r.count} unchanged ${r.count === 1 ? "line" : "lines"}`}
            </span>
          ) : (
            <Line key={i} row={r} />
          ),
        )}
      </pre>
      {rows.length > shown.length ? (
        <p className="m-0 mt-1 flex flex-wrap items-center gap-2 text-sm text-console-muted">
          {`Showing ${shown.length} of ${rows.length} rows.`}
          <Button size="sm" onClick={() => setPages(pages + 1)}>
            Show {Math.min(DIFF_PAGE_ROWS, rows.length - shown.length)} more rows
          </Button>
        </p>
      ) : null}
    </div>
  );
}
