"use client";

import { useState } from "react";
import { setConnectorElicitation, type Connector } from "../../../lib/admin/api/site/connectors";
import { Switch } from "../../ui/console";

/**
 * Whether the connector's server may ask members for input during tool calls (KOBE-986, EL-2): a
 * form, a confirmation or a page to open. On by default; applies at once.
 */
export function ElicitationSection({ connector }: { readonly connector: Connector }) {
  const [enabled, setEnabled] = useState(connector.elicitationEnabled ?? true);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  async function change(next: boolean) {
    setSaving(true);
    setNote(null);
    const res = await setConnectorElicitation(connector.id, next);
    setSaving(false);
    if (res.ok) {
      setEnabled(res.data.enabled);
      setNote({ ok: true, text: "Saved." });
    } else {
      setNote({ ok: false, text: `Not saved: ${res.error.message}` });
    }
  }

  return (
    <section aria-label="Input requests" className="mt-6">
      <h3 className="m-0 mb-2 text-base font-semibold">Input requests</h3>
      <Switch
        label="Let this connector ask members for input"
        checked={enabled}
        disabled={saving}
        onCheckedChange={(checked) => void change(checked)}
        hint={
          enabled
            ? "Its server may show a member a form, a confirmation or a page to open during a tool call."
            : "Kaiju does not let the connector's server ask members for input during tool calls."
        }
      />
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
