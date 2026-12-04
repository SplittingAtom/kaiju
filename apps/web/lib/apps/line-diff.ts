/**
 * A line diff for the template review (KOBE-434): the source is shown as text, never rendered.
 * Common head and tail lines are trimmed; the middle is aligned by longest common subsequence
 * when it is small enough, otherwise shown as the removed block then the added block.
 */
export interface DiffLine {
  readonly kind: "same" | "removed" | "added";
  readonly text: string;
}

/** Largest middle (lines × lines) aligned by LCS; beyond it the blocks are shown whole. */
const MAX_CELLS = 4_000_000;

function lcsMiddle(a: readonly string[], b: readonly string[]): DiffLine[] {
  const n = a.length;
  const m = b.length;
  // lengths[i][j] = LCS of a[i..] and b[j..], in one flat array.
  const lengths = new Uint32Array((n + 1) * (m + 1));
  const at = (i: number, j: number) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      lengths[at(i, j)] =
        a[i] === b[j]
          ? (lengths[at(i + 1, j + 1)] ?? 0) + 1
          : Math.max(lengths[at(i + 1, j)] ?? 0, lengths[at(i, j + 1)] ?? 0);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] ?? "" });
      i += 1;
      j += 1;
    } else if ((lengths[at(i + 1, j)] ?? 0) >= (lengths[at(i, j + 1)] ?? 0)) {
      out.push({ kind: "removed", text: a[i] ?? "" });
      i += 1;
    } else {
      out.push({ kind: "added", text: b[j] ?? "" });
      j += 1;
    }
  }
  for (; i < n; i += 1) out.push({ kind: "removed", text: a[i] ?? "" });
  for (; j < m; j += 1) out.push({ kind: "added", text: b[j] ?? "" });
  return out;
}

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const same = (lines: readonly string[]): DiffLine[] =>
    lines.map((text) => ({ kind: "same", text }));
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);
  const middle =
    midA.length * midB.length <= MAX_CELLS
      ? lcsMiddle(midA, midB)
      : [
          ...midA.map((text): DiffLine => ({ kind: "removed", text })),
          ...midB.map((text): DiffLine => ({ kind: "added", text })),
        ];
  return [...same(a.slice(0, head)), ...middle, ...same(a.slice(a.length - tail))];
}

/**
 * A row of the review: a line, or a collapsed run. A line longer than `maxLineChars` shows a
 * window of it: `start` characters are hidden before it and `more` after it; `full` is the whole
 * line (the same string, not a copy) for "Show full line".
 */
export type DiffRow =
  | (DiffLine & { readonly start?: number; readonly more?: number; readonly full?: string })
  | { readonly kind: "gap"; readonly count: number };

export interface ReviewRowOptions {
  /** Unchanged lines kept on each side of a change (default 3). */
  readonly context?: number;
  /** Longest window shown of a line; the rest is counted (default 400). */
  readonly maxLineChars?: number;
}

/** Characters of a window shown before the first differing one. */
const LEAD_CHARS = 100;

function firstDifference(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  return i;
}

/**
 * For each changed line, the index to centre its window on: the first character that differs
 * from its counterpart (the nth removed line of a changed block against its nth added line);
 * lines without a counterpart start at 0.
 */
function focusPoints(lines: readonly DiffLine[]): Map<number, number> {
  const focus = new Map<number, number>();
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.kind === "same") {
      i += 1;
      continue;
    }
    const removed: number[] = [];
    const added: number[] = [];
    for (; i < lines.length && lines[i]?.kind !== "same"; i += 1) {
      (lines[i]?.kind === "removed" ? removed : added).push(i);
    }
    for (let k = 0; k < Math.min(removed.length, added.length); k += 1) {
      const r = removed[k] as number;
      const a = added[k] as number;
      const at = firstDifference(lines[r]?.text ?? "", lines[a]?.text ?? "");
      focus.set(r, at);
      focus.set(a, at);
    }
  }
  return focus;
}

/**
 * The diff as the review shows it (KOBE-884, templates up to 3 MiB): unchanged runs collapse to
 * `context` lines around each change, and a long line (a minified bundle) is shown as a window
 * around its first differing character (KOBE-886), so a change anywhere in it is visible and the
 * rendered text stays small whatever the template's size.
 */
export function reviewRows(lines: readonly DiffLine[], options: ReviewRowOptions = {}): DiffRow[] {
  const context = options.context ?? 3;
  const maxLineChars = options.maxLineChars ?? 400;
  const focus = focusPoints(lines);
  const line = (l: DiffLine, index: number): DiffRow => {
    if (l.text.length <= maxLineChars) return l;
    const at = focus.get(index) ?? 0;
    const start = Math.max(
      0,
      Math.min(at - Math.min(LEAD_CHARS, maxLineChars >> 2), l.text.length - maxLineChars),
    );
    return {
      kind: l.kind,
      text: l.text.slice(start, start + maxLineChars),
      ...(start > 0 ? { start } : {}),
      more: l.text.length - start - maxLineChars,
      full: l.text,
    };
  };
  const rows: DiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.kind !== "same") {
      rows.push(line(lines[i] as DiffLine, i));
      i += 1;
      continue;
    }
    let end = i;
    while (end < lines.length && lines[end]?.kind === "same") end += 1;
    const keepHead = i === 0 ? 0 : context;
    const keepTail = end === lines.length ? 0 : context;
    if (end - i <= keepHead + keepTail) {
      for (let k = i; k < end; k += 1) rows.push(line(lines[k] as DiffLine, k));
    } else {
      for (let k = i; k < i + keepHead; k += 1) rows.push(line(lines[k] as DiffLine, k));
      rows.push({ kind: "gap", count: end - i - keepHead - keepTail });
      for (let k = end - keepTail; k < end; k += 1) rows.push(line(lines[k] as DiffLine, k));
    }
    i = end;
  }
  return rows;
}
