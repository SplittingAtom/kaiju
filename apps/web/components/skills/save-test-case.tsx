"use client";

import { useEffect, useRef, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import {
  appendExchangeCase,
  caseFromExchange,
  type ExchangeCase,
} from "../../lib/skills/test-case";
import { Button, Checkbox, Field, Textarea, TextInput } from "../ui/console";
import { addCases, CASES_PATH, NOT_A_LIST } from "./add-cases";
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
  /** Closed: `added` names the case added, or null when cancelled. */
  readonly onDone: (added: string | null) => void;
}) {
  const [draft, setDraft] = useState<ExchangeCase>(() =>
    caseFromExchange({ ...exchange, taken: [] }),
  );
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const idProblem = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/.test(draft.id)
    ? undefined
    : "Lowercase letters, digits and hyphens, 1 to 64, starting and ending with a letter or digit.";

  async function add() {
    if (idProblem || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await addCases(teamId, editor, (current, taken) =>
        taken.includes(draft.id) ? null : appendExchangeCase(current, draft),
      );
      if (added.ok) onDone(draft.id);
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
      <Field label="Case id" error={idProblem}>
        <TextInput
          ref={first}
          value={draft.id}
          onChange={(e) => setDraft({ ...draft, id: e.target.value })}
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
        <Button type="submit" size="sm" variant="primary" disabled={busy || !!idProblem}>
          Add to {CASES_PATH}
        </Button>
        <Button type="button" size="sm" onClick={() => onDone(null)}>
          Cancel
        </Button>
      </div>
      {error && <ActionError error={error} />}
    </form>
  );
}
