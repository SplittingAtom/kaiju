"use client";

import { useId, useState } from "react";
import { setConnectorLinkOrigins, type Connector } from "../../../lib/admin/api/site/connectors";
import { Button, Textarea } from "../../ui/console";

/**
 * A connector's app link allowlist (KOBE-656), next to its app templates: the origins its MCP
 * Apps may open in a new tab without asking. One per line: `https://host`, `https://*.host` (any
 * subdomain) or either with a `:port`. Any other https link asks the member first. They also
 * count for pages its server asks members to open during a tool call (KOBE-986, URL mode).
 */
export function LinkOriginsSection({ connector }: { readonly connector: Connector }) {
  const [text, setText] = useState((connector.linkOrigins ?? []).join("\n"));
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const id = useId();

  async function save() {
    setSaving(true);
    setNote(null);
    const origins = text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    const res = await setConnectorLinkOrigins(connector.id, origins);
    setSaving(false);
    if (res.ok) {
      setText(res.data.origins.join("\n"));
      setNote({ ok: true, text: "Saved." });
    } else {
      setNote({ ok: false, text: `Not saved: ${res.error.message}` });
    }
  }

  return (
    <section aria-label="App links" className="mt-6">
      <h3 className="m-0 mb-2 text-base font-semibold">App links</h3>
      <p className="m-0 mb-2 text-sm text-console-muted">
        Sites this connector&apos;s apps may open in a new tab straight away, after a click in the
        app. Any other https link asks the member first. These origins also count for pages the
        connector asks members to open during a tool call.
      </p>
      <label htmlFor={id} className="text-sm">
        Allowed origins, one per line (for example https://*.app.example.com)
      </label>
      <Textarea
        id={id}
        rows={3}
        value={text}
        spellCheck={false}
        onChange={(e) => setText(e.currentTarget.value)}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <Button disabled={saving} onClick={() => void save()}>
          Save app links
        </Button>
        {note ? (
          <span role="status" className={note.ok ? "text-console-muted" : "text-console-danger"}>
            {note.text}
          </span>
        ) : null}
      </div>
    </section>
  );
}
