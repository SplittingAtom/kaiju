"use client";

import { useState, type FormEvent } from "react";
import {
  ELICITATION_TIMEOUT_DEFAULT_MINUTES,
  ELICITATION_TIMEOUT_MAX_MINUTES,
  ELICITATION_TIMEOUT_MIN_MINUTES,
} from "@kaiju/protocol";
import { putSiteSettings } from "../../../lib/admin/api/site/settings";
import { Button, ChoiceGroup, Field, TextInput } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

const MIN = ELICITATION_TIMEOUT_MIN_MINUTES;
const MAX = ELICITATION_TIMEOUT_MAX_MINUTES;

function problem(text: string): string | undefined {
  const n = Number(text);
  return /^[0-9]+$/.test(text) && n >= MIN && n <= MAX
    ? undefined
    : `A whole number from ${MIN} to ${MAX}.`;
}

/**
 * How long a connector's request for a member's input waits before it is declined (KOBE-986,
 * EL-4): 1 to 30 minutes, 10 by default. The server validates and audits a change.
 */
export function ElicitationTimeoutForm({
  minutes,
  onSaved,
}: {
  readonly minutes: number;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [text, setText] = useState(String(minutes));
  const error = problem(text);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (error !== undefined) return;
    const done = await mutation.run(
      () => putSiteSettings({ mcpElicitationTimeoutMinutes: Number(text) }),
      (saved) =>
        `Connector input requests now wait ${saved.mcpElicitationTimeoutMinutes ?? text} minutes for an answer.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Connector input requests">
      <ChoiceGroup legend="Connector input requests" stacked className="my-4">
        <Field
          label="Connector input requests: wait for an answer (minutes)"
          hint={`How long a card asking a member for input waits before it is declined. A tool call's own shorter time limit wins. ${MIN} to ${MAX}; the default is ${ELICITATION_TIMEOUT_DEFAULT_MINUTES}.`}
          error={error}
        >
          <TextInput
            type="number"
            required
            className="w-28"
            min={MIN}
            max={MAX}
            step={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </ChoiceGroup>
      <Button
        type="submit"
        variant="primary"
        disabled={mutation.pending || error !== undefined || Number(text) === minutes}
      >
        Save waiting time
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
