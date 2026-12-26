"use client";

import { useState, type FormEvent } from "react";
import { putSiteSettings, RESOURCE_READ_DEFAULT_MIB } from "../../../lib/admin/api/site/settings";
import { Button, ChoiceGroup, Field, TextInput } from "../../ui/console";
import { MutationStatus } from "../error-notice";
import { useMutation } from "../use-resource";

const MIN = 1;

function problem(text: string, max: number): string | undefined {
  const n = Number(text);
  return /^[0-9]+$/.test(text) && n >= MIN && n <= max
    ? undefined
    : `A whole number from ${MIN} to ${max}.`;
}

/**
 * The most one connector resource read passes on to an agent (KOBE-1122, CR-6): 4 MiB by
 * default; a Site admin raises or lowers it from 1 MiB to the ceiling the install's chart sets
 * (`mcpProxy.limits.resourceReadCeilingMib`, shown here, not changed). A larger resource gives
 * the agent an error instead of its content. The server validates and audits a change.
 */
export function ResourceReadCapForm({
  maxMib,
  ceilingMib,
  onSaved,
}: {
  readonly maxMib: number;
  readonly ceilingMib: number;
  readonly onSaved: () => void;
}) {
  const mutation = useMutation();
  const [text, setText] = useState(String(maxMib));
  const error = problem(text, ceilingMib);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (error !== undefined) return;
    const done = await mutation.run(
      () => putSiteSettings({ mcpResourceReadMaxMib: Number(text) }),
      (saved) =>
        `Connector resource reads now pass on up to ${saved.mcpResourceReadMaxMib ?? text} MiB.`,
    );
    if (done) onSaved();
  }

  return (
    <form onSubmit={onSubmit} aria-label="Connector resource reads">
      <ChoiceGroup legend="Connector resource reads" stacked className="my-4">
        <Field
          label="Largest resource read (MiB)"
          hint={`The most one read of a connector resource passes on to an agent; a larger resource gives the agent an error instead. ${MIN} to ${ceilingMib} MiB (this install's ceiling); the default is ${RESOURCE_READ_DEFAULT_MIB}.`}
          error={error}
        >
          <TextInput
            type="number"
            required
            className="w-28"
            min={MIN}
            max={ceilingMib}
            step={1}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      </ChoiceGroup>
      <Button
        type="submit"
        variant="primary"
        disabled={mutation.pending || error !== undefined || Number(text) === maxMib}
      >
        Save read limit
      </Button>
      <MutationStatus error={mutation.error} notice={mutation.notice} />
    </form>
  );
}
