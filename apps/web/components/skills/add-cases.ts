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
  // A stopped editor (someone else saved; a write failed) saves nothing more: say why instead.
  const stopped = stoppedError(editor);
  if (stopped) return { ok: false, error: stopped };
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

/** Why the editor saves nothing now (it stopped after a conflict or a failed write), or null. */
export function stoppedError(editor: DraftEditor): ApiError | null {
  if (editor.status !== "conflict" && editor.status !== "error") return null;
  return (
    editor.error ?? {
      status: 0,
      code: "not_saved",
      message: "Not saved: the editor stopped saving. Reload the draft, then try again.",
    }
  );
}

/** What adding `what` did: added, or saved and held while the agent's turn holds the draft. */
export function addedText(editor: DraftEditor, what: string, plural = false): string {
  return editor.agentTurn
    ? `${what.charAt(0).toUpperCase()}${what.slice(1)} ${plural ? "are" : "is"} saved and held until the agent's turn ends.`
    : `Added ${what} to ${CASES_PATH}.`;
}
