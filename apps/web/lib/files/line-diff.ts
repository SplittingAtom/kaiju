/**
 * A small line diff for the proposal card (KOBE-592): `before` against `after`, as rows that are
 * kept, removed or added. Common head and tail lines are trimmed first; the middle uses a
 * longest-common-subsequence table, and past `LCS_CELLS_MAX` cells it falls back to "all removed,
 * then all added" so a huge rewrite never freezes the page.
 */
export type DiffRow = {
  readonly kind: "same" | "removed" | "added";
  readonly text: string;
};

const LCS_CELLS_MAX = 4_000_000;

/** Lines of a text; "" has none and a final newline does not make an empty last line. */
export function splitLines(text: string): readonly string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

const rows = (kind: DiffRow["kind"], lines: readonly string[]): DiffRow[] =>
  lines.map((text) => ({ kind, text }));

export function lineDiff(before: string, after: string): readonly DiffRow[] {
  const a = splitLines(before);
  const b = splitLines(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail++;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  return [
    ...rows("same", a.slice(0, head)),
    ...middle(midA, midB),
    ...rows("same", a.slice(a.length - tail)),
  ];
}

function middle(a: readonly string[], b: readonly string[]): DiffRow[] {
  if (a.length === 0 || b.length === 0) return [...rows("removed", a), ...rows("added", b)];
  if ((a.length + 1) * (b.length + 1) > LCS_CELLS_MAX) {
    return [...rows("removed", a), ...rows("added", b)];
  }
  const w = b.length + 1;
  const table = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * w + j] =
        a[i] === b[j]
          ? (table[(i + 1) * w + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * w + j] ?? 0, table[i * w + j + 1] ?? 0);
    }
  }
  const out: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] ?? "" });
      i++;
      j++;
    } else if ((table[(i + 1) * w + j] ?? 0) >= (table[i * w + j + 1] ?? 0)) {
      out.push({ kind: "removed", text: a[i++] ?? "" });
    } else {
      out.push({ kind: "added", text: b[j++] ?? "" });
    }
  }
  return [...out, ...rows("removed", a.slice(i)), ...rows("added", b.slice(j))];
}

/**
 * KOBE-943: most rows the proposal card renders. A 512 KiB proposal can have 512 Ki lines, and
 * every row is a DOM node, so past this the card folds unchanged runs and then stops, saying how
 * many lines it left out. The recorded proposal is unchanged: Accept commits all of it.
 */
export const DIFF_RENDER_MAX_ROWS = 2_000;
/** Unchanged lines kept next to a change when unchanged runs are folded. */
export const DIFF_CONTEXT_LINES = 3;

/** A row as rendered: a diff row, a folded unchanged run, or the lines left out at the end. */
export type DisplayRow =
  | DiffRow
  | { readonly kind: "skipped"; readonly count: number }
  | { readonly kind: "more"; readonly count: number };

/** What the card renders of `rows`: all of them up to the limit, else folded and capped. */
export function displayRows(rows: readonly DiffRow[]): readonly DisplayRow[] {
  if (rows.length <= DIFF_RENDER_MAX_ROWS) return rows;
  const folded = foldUnchanged(rows);
  if (folded.length <= DIFF_RENDER_MAX_ROWS) return folded;
  const shown = folded.slice(0, DIFF_RENDER_MAX_ROWS);
  const lines = (r: DisplayRow) => (r.kind === "skipped" || r.kind === "more" ? r.count : 1);
  const hidden = folded.slice(DIFF_RENDER_MAX_ROWS).reduce((n, r) => n + lines(r), 0);
  return [...shown, { kind: "more", count: hidden }];
}

/** Unchanged runs reduced to {@link DIFF_CONTEXT_LINES} lines next to each change. */
function foldUnchanged(rows: readonly DiffRow[]): DisplayRow[] {
  const out: DisplayRow[] = [];
  let i = 0;
  while (i < rows.length) {
    if (rows[i]?.kind !== "same") {
      out.push(rows[i] as DiffRow);
      i += 1;
      continue;
    }
    let end = i;
    while (end < rows.length && rows[end]?.kind === "same") end += 1;
    const keepBefore = i === 0 ? 0 : DIFF_CONTEXT_LINES;
    const keepAfter = end === rows.length ? 0 : DIFF_CONTEXT_LINES;
    const run = rows.slice(i, end);
    if (run.length <= keepBefore + keepAfter) {
      out.push(...run);
    } else {
      out.push(...run.slice(0, keepBefore));
      out.push({ kind: "skipped", count: run.length - keepBefore - keepAfter });
      out.push(...run.slice(run.length - keepAfter));
    }
    i = end;
  }
  return out;
}
