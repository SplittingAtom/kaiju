"use client";

import { useEffect, useId, useRef, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import { caseIdsOf } from "../../lib/skills/case-suggestions";
import { readDraftText } from "../../lib/skills/drafts-api";
import {
  appendExchangeCase,
  caseFromExchange,
  type ExchangeCase,
} from "../../lib/skills/test-case";
import { Button, Checkbox, Field, Textarea, TextInput } from "../ui/console";
import { addCases, addedText, CASES_PATH, NOT_A_LIST, stoppedError } from "./add-cases";
import { ActionError } from "./builder/action-error";
import type { TestExchange } from "./save-test-case-action";
import type { DraftEditor } from "./use-draft-editor";

/**
 * A test-chat exchange saved as an eval case (KOBE-964, spec skill-builder SB-13): the form starts
 * from the prompt, whether the draft was used and the reply, and adds the case to
 * evals/cases.yaml through the editor (autosaved at its revision, held during an agent turn like
 * any edit).
 */
/** The case's fields before it is added; focus starts on its id. */
export function SaveCaseForm({
  teamId,
  editor,
  exchange,
  onDone,
}: {
  readonly teamId: string;
  readonly editor: DraftEditor;
  readonly exchange: TestExchange;
  /** Closed: what happened (added, or held for the agent's turn), or null when cancelled. */
  readonly onDone: (message: string | null) => void;
}) {
  const [draft, setDraft] = useState<ExchangeCase>(() =>
    caseFromExchange({ ...exchange, taken: [] }),
  );
  const [taken, setTaken] = useState<readonly string[]>([]);
  const idEdited = useRef(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const idField = useId();
  // The control that opened the form (an answer's Save as eval case): focus goes back there.
  const [opener] = useState(() =>
    typeof document === "undefined" ? null : (document.activeElement as HTMLElement | null),
  );
  useEffect(() => first.current?.focus(), []);

  // The suite's ids: the suggested id avoids them, and a taken one is refused at the field.
  const hasCases = editor.files.some((f) => f.path === CASES_PATH);
  const casesText = editor.texts[CASES_PATH];
  const { id: draftId } = editor.draft;
  useEffect(() => {
    let live = true;
    const use = (text: string | undefined) => {
      const ids = caseIdsOf(text);
      setTaken(ids);
      if (!idEdited.current)
        setDraft((d) => ({ ...d, id: caseFromExchange({ ...exchange, taken: ids }).id }));
    };
    if (casesText !== undefined || !hasCases) use(casesText);
    else
      void readDraftText(teamId, draftId, CASES_PATH).then((res) => {
        if (live && res.ok) use(res.data);
      });
    return () => {
      live = false;
    };
  }, [teamId, draftId, hasCases, casesText, exchange]);

  const idProblem = !/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/.test(draft.id)
    ? "Lowercase letters, digits and hyphens, 1 to 64, starting and ending with a letter or digit."
    : taken.includes(draft.id)
      ? `That id is already in ${CASES_PATH}.`
      : undefined;

  const close = (message: string | null) => {
    if (opener?.isConnected) opener.focus();
    onDone(message);
  };

  async function add() {
    if (busy) return;
    if (idProblem) {
      // The field's error, focused so it is read; the id field is right above it.
      const shown = document.getElementById(`${idField}-error`);
      shown?.setAttribute("tabindex", "-1");
      shown?.focus();
      return;
    }
    const stopped = stoppedError(editor);
    if (stopped) return setError(stopped);
    setBusy(true);
    setError(null);
    try {
      const added = await addCases(teamId, editor, (current, ids) =>
        ids.includes(draft.id) ? null : appendExchangeCase(current, draft),
      );
      if (added.ok) close(addedText(editor, `the case ${draft.id}`));
      else if ("notAList" in added)
        setError({
          status: 0,
          code: "not_a_list",
          message: `${NOT_A_LIST} Or the id ${draft.id} is taken: choose another.`,
        });
      else setError(added.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      aria-labelledby="save-case-heading"
      className="mb-2 flex flex-col gap-2 rounded-lg border border-console-border p-2"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <h3 id="save-case-heading" className="m-0 text-sm font-semibold">
        Save this exchange as an eval case
      </h3>
      <Field id={idField} label="Case id" error={idProblem}>
        <TextInput
          ref={first}
          value={draft.id}
          onChange={(e) => {
            idEdited.current = true;
            setDraft({ ...draft, id: e.target.value });
          }}
        />
      </Field>
      <Field label="Prompt">
        <Textarea
          rows={2}
          value={draft.prompt}
          onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
        />
      </Field>
      <Checkbox
        label="The skill should be used"
        checked={draft.triggers}
        onChange={(e) => setDraft({ ...draft, triggers: e.target.checked })}
      />
      <Field label="What a good answer does (judge rubric)" hint="Leave empty for no judge.">
        <Textarea
          rows={4}
          value={draft.judge}
          onChange={(e) => setDraft({ ...draft, judge: e.target.value })}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          Add to {CASES_PATH}
        </Button>
        <Button type="button" size="sm" onClick={() => close(null)}>
          Cancel
        </Button>
      </div>
      {error && <ActionError error={error} />}
    </form>
  );
}
