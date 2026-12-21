"use client";

import { useEffect, useRef, useState } from "react";
import {
  SCENARIO_EXPECTED_MAX,
  SCENARIO_PROMPT_MAX,
  SCENARIO_TITLE_MAX,
  type ScenarioInput,
} from "../../../lib/agents/scenarios-api";
import { Button, Field, Textarea, TextInput } from "../../ui/console";

/**
 * A scenario's fields (spec 5.7): a title, the prompt (what someone asks the agent, up to 8,000
 * characters) and, optionally, the expected behaviour the judge grades the reply against.
 */
export function ScenarioForm({
  initial,
  heading,
  pending,
  onSave,
  onCancel,
}: {
  readonly initial: ScenarioInput;
  readonly heading: string;
  readonly pending: boolean;
  readonly onSave: (input: ScenarioInput) => void;
  readonly onCancel: () => void;
}) {
  const [title, setTitle] = useState(initial.title);
  const [prompt, setPrompt] = useState(initial.prompt);
  const [expected, setExpected] = useState(initial.expected ?? "");
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const ready = title.trim() !== "" && prompt.trim() !== "";
  return (
    <form
      aria-label={heading}
      className="my-3 flex flex-col gap-2 rounded-md border border-console-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSave({ title, prompt, expected: expected.trim() === "" ? null : expected });
      }}
    >
      <p className="m-0 text-sm font-medium">{heading}</p>
      <Field label="Title" required>
        <TextInput
          ref={first}
          maxLength={SCENARIO_TITLE_MAX}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </Field>
      <Field label="Prompt" hint="What someone asks the agent." required>
        <Textarea
          rows={4}
          maxLength={SCENARIO_PROMPT_MAX}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </Field>
      <Field
        label="Expected behaviour"
        hint="Optional. What a good answer does; a judge model grades each reply against it."
      >
        <Textarea
          rows={2}
          maxLength={SCENARIO_EXPECTED_MAX}
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="primary" disabled={!ready || pending}>
          Save scenario
        </Button>
        <Button type="button" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
