import type { ApiError } from "../../lib/api/client";
import { caseIdsOf } from "../../lib/skills/case-suggestions";
import { readDraftText } from "../../lib/skills/drafts-api";
import type { DraftEditor } from "./use-draft-editor";

export const CASES_PATH = "evals/cases.yaml";

export type AddCasesResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: ApiError }
  | { readonly ok: false; readonly notAList: true };

/**
 * Appends cases to `evals/cases.yaml` through the editor (KOBE-328's Suggest cases; KOBE-964's
 * trigger test and test exchanges): the same autosaved write as typing in the file, at the
 * editor's revision, held during an agent turn like any edit. `make` gets the current text and
 * the ids taken, and returns the new text, or null when the file isn't a list of cases.
 */
export async function addCases(
  teamId: string,
  editor: DraftEditor,
  make: (current: string | undefined, taken: readonly string[]) => string | null,
): Promise<AddCasesResult> {
  const has = editor.files.some((f) => f.path === CASES_PATH);
  let current = editor.texts[CASES_PATH];
  if (has && current === undefined) {
    const read = await readDraftText(teamId, editor.draft.id, CASES_PATH);
    if (!read.ok) return { ok: false, error: read.error };
    current = read.data;
  }
  const next = make(current, caseIdsOf(current));
  if (next === null) return { ok: false, notAList: true };
  if (!has) {
    const err = await editor.addFile(CASES_PATH);
    if (err) return { ok: false, error: err };
  }
  editor.edit(CASES_PATH, next);
  return { ok: true };
}

export const NOT_A_LIST = `${CASES_PATH} isn't a list of cases yet: fix it, then try again.`;
