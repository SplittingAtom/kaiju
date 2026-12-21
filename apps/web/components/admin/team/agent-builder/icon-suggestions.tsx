"use client";

import { useMemo } from "react";
import { suggestAgentIcons } from "../../../../lib/agents/icon-suggestions";
import { AgentIconGlyph } from "../../../agents/agent-icon";
import { Button } from "../../../ui/console";
import { AGENT_ICONS } from "./agent-icons";

const NAMES = [...AGENT_ICONS.keys()];

/**
 * Up to six icons suggested from the agent's name, role and description (KOBE-1035, spec 5.14,
 * AB-19), beside the icon picker: one click sets one. The chat's agent can set an icon by name
 * too (`edit_agent_draft`), which shows here as its change.
 */
export function IconSuggestions({
  texts,
  current,
  onChoose,
}: {
  readonly texts: readonly string[];
  readonly current: string;
  readonly onChoose: (icon: string) => void;
}) {
  const key = texts.join("\n");
  const suggested = useMemo(
    () => suggestAgentIcons(NAMES, key.split("\n")).filter((name) => name !== current),
    [key, current],
  );
  if (suggested.length === 0) return null;
  return (
    <div role="group" aria-label="Suggested icons" className="flex flex-wrap items-center gap-1">
      <span className="text-sm text-console-muted">Suggested:</span>
      {suggested.map((name) => (
        <Button
          key={name}
          type="button"
          size="sm"
          className="gap-1"
          aria-label={`Use icon ${name}`}
          onClick={() => onChoose(name)}
        >
          <AgentIconGlyph name={name} />
          {name}
        </Button>
      ))}
    </div>
  );
}
