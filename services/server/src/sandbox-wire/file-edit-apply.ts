import type { FileEdit } from "@kaiju/protocol";

/** Characters of an edit's `old` quoted in an error. */
const EXCERPT_CHARS = 60;

export type ApplyFileEditsResult =
  | { readonly ok: true; readonly content: string }
  | {
      readonly ok: false;
      readonly index: number;
      readonly reason: "missing" | "not_unique";
      readonly message: string;
    };

/** A short, single-line quote of `old` for the model (JSON string escapes show line breaks). */
function excerpt(old: string): string {
  const cut = old.length > EXCERPT_CHARS ? `${old.slice(0, EXCERPT_CHARS)}…` : old;
  return JSON.stringify(cut);
}

/** Times `needle` occurs in `text`, overlapping matches included, counting at most to 2. */
function matches(text: string, needle: string): { readonly first: number; readonly count: number } {
  const first = text.indexOf(needle);
  if (first === -1) return { first, count: 0 };
  return { first, count: text.indexOf(needle, first + 1) === -1 ? 1 : 2 };
}

function countAll(text: string, needle: string): number {
  let n = 0;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) n++;
  return n;
}

/**
 * KOBE-879 (html-iteration HI11): applies `propose_file_edit` edits to the proposal's base, in
 * order, each to the text the edits before it left. Each `old` must occur exactly once (an
 * overlapping second occurrence counts); it is replaced literally by `new`. The first edit that
 * does not match fails the whole list, named by its index and an excerpt of its `old`.
 */
export function applyFileEdits(base: string, edits: readonly FileEdit[]): ApplyFileEditsResult {
  let text = base;
  for (const [index, edit] of edits.entries()) {
    const found = matches(text, edit.old);
    if (found.count !== 1) {
      const name = `edits[${index}] (old ${excerpt(edit.old)})`;
      return found.count === 0
        ? {
            ok: false,
            index,
            reason: "missing",
            message: `${name} was not found in the file${index > 0 ? " after the edits before it" : ""}; nothing was proposed. Copy old exactly from the file's current content.`,
          }
        : {
            ok: false,
            index,
            reason: "not_unique",
            message: `${name} occurs ${countAll(text, edit.old)} times in the file; nothing was proposed. Include more surrounding text so it matches once.`,
          };
    }
    text = text.slice(0, found.first) + edit.new + text.slice(found.first + edit.old.length);
  }
  return { ok: true, content: text };
}
