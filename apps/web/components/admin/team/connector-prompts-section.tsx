"use client";

import { useState, type FormEvent } from "react";
import {
  promptLabel,
  promptSlashWord,
  setConnectorPrompts,
  type ConnectorPrompt,
} from "../../../lib/chat/connector-prompts";
import { Button, Checkbox, ChoiceGroup } from "../../ui/console";
import type { Mutation } from "../use-resource";

/**
 * A connector's prompts in the Team console (KOBE-988, MCP-6): the prompts a Site admin approved
 * for an enabled connector, each offered to the Workspace's members as a `/` command only when
 * ticked here (off by default). Members see a prompt's text before sending it; agents never call
 * prompts.
 */
export function ConnectorPromptsSection({
  teamId,
  connectorId,
  connectorName,
  prompts,
  mutation,
  onChanged,
}: {
  readonly teamId: string;
  readonly connectorId: string;
  readonly connectorName: string;
  /** This connector's approved prompts. */
  readonly prompts: readonly ConnectorPrompt[];
  readonly mutation: Mutation;
  readonly onChanged: () => void;
}) {
  const [ticked, setTicked] = useState<readonly string[]>(
    prompts.filter((p) => p.enabled).map((p) => p.name),
  );
  if (prompts.length === 0) return null;

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const done = await mutation.run(
      () => setConnectorPrompts(teamId, connectorId, ticked),
      () => `Saved the prompts offered from ${connectorName}.`,
    );
    if (done) onChanged();
  }

  const toggle = (name: string) =>
    setTicked((cur) => (cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]));

  return (
    <form onSubmit={save} aria-label={`Prompts of ${connectorName}`} className="mt-3">
      <ChoiceGroup
        legend="Prompts members may use as / commands"
        hint="Members fill in the prompt's fields and see its text in their message box before they send it."
        stacked
      >
        {prompts.map((p) => (
          <Checkbox
            key={p.name}
            label={`/${promptSlashWord(p)}: ${promptLabel(p)}`}
            hint={p.description ?? undefined}
            checked={ticked.includes(p.name)}
            disabled={mutation.pending}
            onChange={() => toggle(p.name)}
          />
        ))}
      </ChoiceGroup>
      <div className="mt-2">
        <Button type="submit" disabled={mutation.pending}>
          Save prompts<span className="sr-only"> of {connectorName}</span>
        </Button>
      </div>
    </form>
  );
}
