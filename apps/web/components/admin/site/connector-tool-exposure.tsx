"use client";

import { useState } from "react";
import {
  CONNECTOR_TOOL_EXPOSURE_DEFAULT,
  DEFERRED_TOOLS_THRESHOLD,
  runToolExposure,
  type ConnectorToolExposure,
} from "@kaiju/protocol";
import { setConnectorToolExposure, type Connector } from "../../../lib/admin/api/site/connectors";
import { ChoiceGroup, Radio } from "../../ui/console";

const CHOICES: readonly { value: ConnectorToolExposure; label: string; hint: string }[] = [
  {
    value: "auto",
    label: "Automatic",
    hint: `Deferred when a conversation is offered more than ${DEFERRED_TOOLS_THRESHOLD} of its tools, otherwise direct.`,
  },
  {
    value: "direct",
    label: "Direct",
    hint: "The agent sees every tool on every model call.",
  },
  {
    value: "deferred",
    label: "Deferred",
    hint: "The agent sees the connector's name and looks up the tools it needs, which then stay available in that conversation.",
  },
];

/**
 * How a connector's tools reach the agent (KOBE-1067): Automatic (the default rule), Direct or
 * Deferred. Applies from each conversation's next message; every call is still checked by policy.
 */
export function ToolExposureSection({ connector }: { readonly connector: Connector }) {
  const [value, setValue] = useState(connector.toolExposure ?? CONNECTOR_TOOL_EXPOSURE_DEFAULT);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const automatic = runToolExposure("auto", connector.toolCount);

  async function change(next: ConnectorToolExposure) {
    const previous = value;
    // Shown at once (the radio the admin picked stays picked), put back if the save fails.
    setValue(next);
    setSaving(true);
    setNote(null);
    const res = await setConnectorToolExposure(connector.id, next);
    setSaving(false);
    if (res.ok) {
      setValue(res.data.toolExposure);
      setNote({ ok: true, text: "Saved." });
    } else {
      setValue(previous);
      setNote({ ok: false, text: `Not saved: ${res.error.message}` });
    }
  }

  return (
    <section aria-label="How the agent sees its tools" className="mt-6">
      <h3 className="m-0 mb-2 text-base font-semibold">How the agent sees its tools</h3>
      <ChoiceGroup
        legend="Tool exposure"
        stacked
        hint={`With all ${connector.toolCount} pinned tools offered, Automatic is ${automatic === "deferred" ? "deferred" : "direct"}. Each tool call is still checked by policy and approvals.`}
      >
        {CHOICES.map((choice) => (
          <Radio
            key={choice.value}
            name={`tool-exposure-${connector.id}`}
            value={choice.value}
            label={choice.label}
            hint={choice.hint}
            checked={value === choice.value}
            disabled={saving}
            onChange={() => void change(choice.value)}
          />
        ))}
      </ChoiceGroup>
      {note ? (
        <p
          role="status"
          className={`m-0 mt-1 text-sm ${note.ok ? "text-console-muted" : "text-console-danger"}`}
        >
          {note.text}
        </p>
      ) : null}
    </section>
  );
}
