"use client";

import { useState, type FormEvent } from "react";
import {
  AGENT_QUESTION_WAIT_DEFAULT_MINUTES,
  AGENT_QUESTION_WAIT_MAX_MINUTES,
  AGENT_QUESTION_WAIT_MIN_MINUTES,
} from "@kaiju/protocol";
import { putSiteSettings } from "../../../lib/admin/api/site/settings";
import { Button, ChoiceGroup, Field, TextInput } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

const MIN = AGENT_QUESTION_WAIT_MIN_MINUTES;
const MAX = AGENT_QUESTION_WAIT_MAX_MINUTES;

function problem(text: string): string | undefined {
  const n = Number(text);
  return /^[0-9]+$/.test(text) && n >= MIN && n <= MAX
    ? undefined
    : `A whole number from ${MIN} to ${MAX}.`;
}

/**
 * How long an agent's questions (`ask_user`) wait for the member before the agent goes on
 * without them (KOBE-1172, AU-3): 1 to 60 minutes, 30 by default. The server validates and
 * audits a change (`site.settings.updated`).
 */
export function AgentQuestionWaitForm({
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
      () => putSiteSettings({ agentQuestionWaitMinutes: Number(text) }),
      (saved) =>
        `Agent questions now wait ${saved.agentQuestionWaitMinutes ?? text} minutes for an answer.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Agent question wait">
      <ChoiceGroup legend="Agent question wait" stacked className="my-4">
        <Field
          label="Agent question wait (minutes)"
          hint={`How long an agent's questions wait for the member's answer before the agent goes on without it. The member can still answer anyway afterwards, as a message. Questions already waiting keep their time. ${MIN} to ${MAX}; the default is ${AGENT_QUESTION_WAIT_DEFAULT_MINUTES}.`}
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
        Save question wait
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
