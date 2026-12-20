"use client";

import { AGENT_MEMORY_SETTINGS, type AgentMemorySetting } from "@kaiju/protocol";
import { useId } from "react";
import { ChoiceGroup, Radio } from "../../../ui/console";
import { MEMORY_SETTING_LABELS } from "./memory-setting";

const AS_PUBLISHED = "as-published";

/**
 * The draft's memory setting (KOBE-1031 over KOBE-1030's `draft_memory`, spec 5.1, AB-3): saved
 * with the draft and published with its next version. "As the published version" keeps the
 * current version's setting. Your change here is never pending; a widening Kaiju proposes from the
 * chat waits under Pending changes.
 */
export function DraftMemoryField({
  value,
  readOnly,
  onChange,
}: {
  readonly value: AgentMemorySetting | null;
  readonly readOnly: boolean;
  readonly onChange: (memory: AgentMemorySetting | null) => void;
}) {
  const name = useId();
  const options: readonly (AgentMemorySetting | typeof AS_PUBLISHED)[] = [
    AS_PUBLISHED,
    ...AGENT_MEMORY_SETTINGS,
  ];
  return (
    <ChoiceGroup legend="Memory in the draft" stacked>
      {options.map((o) => (
        <Radio
          key={o}
          name={name}
          value={o}
          checked={(value ?? AS_PUBLISHED) === o}
          disabled={readOnly}
          onChange={() => onChange(o === AS_PUBLISHED ? null : o)}
          label={o === AS_PUBLISHED ? "As the published version" : MEMORY_SETTING_LABELS[o].label}
          hint={
            o === AS_PUBLISHED
              ? "The next version keeps the current version's setting (All memory if none)."
              : MEMORY_SETTING_LABELS[o].hint
          }
        />
      ))}
    </ChoiceGroup>
  );
}
