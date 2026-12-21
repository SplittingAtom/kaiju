"use client";

import type { FieldErrors, FormState } from "../../../../lib/admin/agent-builder/form-model";
import { promptSelectionRequest } from "../../../../lib/agents/helper-requests";
import { SelectAndAsk, selectionIn, type Ask } from "../../../skills/builder/ask-kaiju";
import { Field, Textarea } from "../../../ui/console";
import { useFieldGrid } from "./editor-layout";
import { fieldError } from "./field-errors";

/** Beside a chat: the agent the prompt belongs to, and the conversation's composer. */
export interface PromptAsk {
  readonly agent: { readonly id: string; readonly name: string };
  readonly ask: Ask;
}

const PROMPT = "the system prompt";

/**
 * The editor's Instructions section (KOBE-1031, spec AB-11): the system prompt and the
 * conversation starters. Beside a chat (KOBE-1039, 5.3) select text in the prompt and **Ask Kaiju
 * to change this**: the selection and what should change go to the chat box, as the skill
 * builder's select and ask; Kaiju's change lands as a revision with a diff and Undo.
 */
export function InstructionsFields({
  form,
  prompt,
  errors,
  readOnly,
  onPromptSelect,
  onChange,
  onPromptChange,
}: {
  readonly form: FormState;
  readonly prompt: string;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
  /** Text selected in the system prompt (for Ask Kaiju to change this). */
  readonly onPromptSelect?: ((text: string) => void) | undefined;
  readonly onChange: (next: FormState) => void;
  readonly onPromptChange: (prompt: string) => void;
}) {
  const { grid, wide } = useFieldGrid();
  return (
    <div className={grid}>
      <Field
        label="System prompt"
        hint="What the agent is told at the start of every conversation."
        error={fieldError(errors.prompt)}
        className={wide}
      >
        <Textarea
          className="min-h-72 w-full resize-y font-mono read-only:bg-console-panel"
          value={prompt}
          readOnly={readOnly}
          onChange={(e) => onPromptChange(e.target.value)}
          onSelect={(e) => {
            const text = selectionIn(e.target);
            // A click that collapses the selection keeps the last one for the button.
            if (text !== "") onPromptSelect?.(text);
          }}
        />
      </Field>
      <Field
        label="Conversation starters"
        hint="Up to 8, one per line."
        error={fieldError(errors.starters)}
        className={wide}
      >
        <Textarea
          rows={4}
          value={form.starters}
          readOnly={readOnly}
          className="w-full read-only:bg-console-panel"
          onChange={(e) => onChange({ ...form, starters: e.target.value })}
        />
      </Field>
    </div>
  );
}

/**
 * Below the Instructions form (a form of its own): **Ask Kaiju to change this** on the text
 * selected in the system prompt, while the prompt still holds it.
 */
export function PromptSelectAndAsk({
  promptAsk,
  prompt,
  selected,
}: {
  readonly promptAsk: PromptAsk;
  readonly prompt: string;
  readonly selected: string;
}) {
  // The prompt changed under the selection (an edit, Kaiju's revision): it no longer quotes it.
  const selection =
    selected !== "" && prompt.includes(selected) ? { path: PROMPT, text: selected } : null;
  return (
    <div className="my-3">
      <SelectAndAsk
        draft={promptAsk.agent}
        selection={selection}
        ask={promptAsk.ask}
        emptyHint="Select text in the system prompt first."
        request={(s, instruction) =>
          promptSelectionRequest({ agent: promptAsk.agent, selection: s.text, instruction })
        }
      />
    </div>
  );
}
