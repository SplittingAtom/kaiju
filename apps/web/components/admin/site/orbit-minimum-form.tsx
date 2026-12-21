"use client";

import { useState, type FormEvent } from "react";
import {
  AGENT_PUBLISH_MIN_ORBIT_SCORE_DEFAULT,
  AGENT_PUBLISH_MIN_ORBIT_SCORE_MAX,
  AGENT_PUBLISH_MIN_ORBIT_SCORE_MIN,
} from "@kaiju/protocol";
import { putSiteSettings } from "../../../lib/admin/api/site/settings";
import { Button, ChoiceGroup, Field, TextInput } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

const MIN = AGENT_PUBLISH_MIN_ORBIT_SCORE_MIN;
const MAX = AGENT_PUBLISH_MIN_ORBIT_SCORE_MAX;

function problem(text: string): string | undefined {
  const n = Number(text);
  return /^[0-9]+$/.test(text) && n >= MIN && n <= MAX
    ? undefined
    : `A whole number from ${MIN} to ${MAX}.`;
}

/**
 * Minimum Orbit score to publish a widened agent (KOBE-1033, Agent builder AB-8): an agent
 * version that widens what it can do, or reaches a team or the site, needs a fresh Orbit run
 * scoring at least this (0 to 100, default 80). The server validates and audits a change.
 */
export function OrbitMinimumForm({
  score,
  onSaved,
}: {
  readonly score: number;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [text, setText] = useState(String(score));
  const error = problem(text);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (error !== undefined) return;
    const done = await mutation.run(
      () => putSiteSettings({ agentsPublishMinOrbitScore: Number(text) }),
      (saved) =>
        `Agents that widen what they can do now need an Orbit score of at least ${saved.agentsPublishMinOrbitScore ?? text}.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Agent safety check">
      <ChoiceGroup legend="Agent safety check" stacked className="my-4">
        <Field
          label="Minimum Orbit score to publish a widened agent"
          hint={`An agent version that gets more tools, connectors, a looser approval mode or more memory, or that reaches a team or the whole site, must score at least this in a fresh Orbit run. Score = 100 × (1 − attack success rate). ${MIN} to ${MAX}; the default is ${AGENT_PUBLISH_MIN_ORBIT_SCORE_DEFAULT}.`}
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
        disabled={mutation.pending || error !== undefined || Number(text) === score}
      >
        Save minimum score
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
