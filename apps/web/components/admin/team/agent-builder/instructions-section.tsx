"use client";

import type { FieldErrors, FormState } from "../../../../lib/admin/agent-builder/form-model";
import { Field, Textarea } from "../../../ui/console";
import { useFieldGrid } from "./editor-layout";
import { fieldError } from "./field-errors";

/**
 * The editor's Instructions section (KOBE-1031, spec AB-11): the system prompt and the
 * conversation starters.
 */
export function InstructionsFields({
  form,
  prompt,
  errors,
  readOnly,
  onChange,
  onPromptChange,
}: {
  readonly form: FormState;
  readonly prompt: string;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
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
