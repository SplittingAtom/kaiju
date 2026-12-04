/**
 * A line-based three-way merge (KOBE-878, html-iteration HI10): "Apply to the current file" on a
 * proposal whose file changed after it was proposed. `base` is the version the proposal was based
 * on, `ours` the file now, `theirs` the proposal. Each side's changes against `base` are hunks of
 * base lines; when no hunk of one side overlaps or touches a hunk of the other (the same change on
 * both sides counts once), both apply. Anything else is refused: a merge there would be a guess,
 * so the member keeps only Discard. Lines keep their own endings (`\r` stays on the line).
 */
import { lineDiff, splitLines } from "./line-diff";

export type MergeResult = { readonly ok: true; readonly text: string } | { readonly ok: false };

interface Hunk {
  /** Base lines `start` (inclusive) to `end` (exclusive) become `lines`. */
  readonly start: number;
  readonly end: number;
  readonly lines: readonly string[];
}

function hunksOf(base: string, side: string): readonly Hunk[] {
  const out: Hunk[] = [];
  let at = 0;
  let open: { start: number; end: number; lines: string[] } | null = null;
  for (const row of lineDiff(base, side)) {
    if (row.kind === "same") {
      if (open) out.push(open);
      open = null;
      at += 1;
      continue;
    }
    open ??= { start: at, end: at, lines: [] };
    if (row.kind === "removed") {
      at += 1;
      open.end = at;
    } else {
      open.lines.push(row.text);
    }
  }
  if (open) out.push(open);
  return out;
}

const same = (a: Hunk, b: Hunk) =>
  a.start === b.start &&
  a.end === b.end &&
  a.lines.length === b.lines.length &&
  a.lines.every((line, i) => line === b.lines[i]);

/** Overlapping or touching (an insertion at either edge counts): a guess, so a conflict. */
const clash = (a: Hunk, b: Hunk) => a.start <= b.end && b.start <= a.end;

const endsWithNewline = (text: string) => text.endsWith("\n");

export function merge3(base: string, ours: string, theirs: string): MergeResult {
  const mine = hunksOf(base, ours);
  const proposed = hunksOf(base, theirs).filter((h) => !mine.some((m) => same(m, h)));
  if (mine.some((m) => proposed.some((p) => clash(m, p)))) return { ok: false };
  const hunks = [...mine, ...proposed].sort((a, b) => a.start - b.start);
  const lines = splitLines(base);
  const merged: string[] = [];
  let at = 0;
  for (const hunk of hunks) {
    merged.push(...lines.slice(at, hunk.start), ...hunk.lines);
    at = hunk.end;
  }
  merged.push(...lines.slice(at));
  const baseNewline = endsWithNewline(base);
  const newline =
    endsWithNewline(ours) !== baseNewline ? endsWithNewline(ours) : endsWithNewline(theirs);
  const text = merged.join("\n");
  return { ok: true, text: merged.length > 0 && newline ? `${text}\n` : text };
}
