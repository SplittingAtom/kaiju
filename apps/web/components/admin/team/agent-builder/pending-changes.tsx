"use client";

import { useState } from "react";
import type { AgentDetail } from "../../../../lib/admin/api/team/agent-builder";
import type { ApiError } from "../../../../lib/api/client";
import {
  decideWidening,
  WIDENING_SETTINGS,
  type DraftTarget,
  type HeldChange,
  type WideningSetting,
} from "../../../../lib/agents/draft-api";
import { fieldLabel } from "../../../../lib/agents/draft-diff";
import { Button, Notice, Section } from "../../../ui/console";
import { ErrorNotice } from "../../error-notice";

const isSetting = (field: string): field is WideningSetting =>
  (WIDENING_SETTINGS as readonly string[]).includes(field);

/** What a widening adds and takes away, in words. */
function changeLines(change: HeldChange): string[] {
  const c = change.classification;
  if (!c) return [change.removed ? "Clears the setting." : "Changes the setting."];
  const field = change.field;
  if (field === "approval_mode" || field === "codemode" || field === "memory") {
    const from = c.removed[0];
    const to = c.added[0];
    return [`From ${from ?? "the default"} to ${to ?? "the default"}.`];
  }
  const lines: string[] = [];
  if (c.added.length > 0) lines.push(`Adds ${c.added.join(", ")}.`);
  if (c.removed.length > 0) lines.push(`Removes ${c.removed.join(", ")}.`);
  if (c.granted && c.granted.length > 0)
    lines.push(
      `Newly allows ${c.granted.length === 1 ? "the tool" : "the tools"} ${c.granted.join(", ")}.`,
    );
  return lines.length > 0 ? lines : ["Changes the setting."];
}

/**
 * Pending changes (KOBE-1031, spec 5.5, AB-3): each widening of tools, connectors, approval mode
 * or memory the chat agent proposed, with what it adds; **Confirm** applies it as your revision,
 * **Dismiss** drops it. Changes you make in the editor are never pending.
 */
export function PendingChanges({
  target,
  agent,
  held,
  onAgent,
}: {
  readonly target: DraftTarget;
  readonly agent: AgentDetail;
  readonly held: readonly HeldChange[];
  readonly onAgent: (agent: AgentDetail, notice: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ field: string; error: ApiError } | null>(null);
  const pending = held.filter(
    (h): h is HeldChange & { field: WideningSetting } =>
      h.kind === "widening" && isSetting(h.field),
  );
  if (pending.length === 0) return null;

  const decide = async (setting: WideningSetting, decision: "confirm" | "dismiss") => {
    setBusy(true);
    setFailed(null);
    try {
      const res = await decideWidening(target, agent, setting, decision);
      if (res.ok)
        onAgent(
          res.data.agent,
          `${decision === "confirm" ? "Confirmed" : "Dismissed"} the change to ${fieldLabel(setting)}.`,
        );
      else setFailed({ field: setting, error: res.error });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      id="pending-changes-title"
      title="Pending changes"
      description="Kaiju proposed these from the chat. They give the agent more power, so they wait for you."
    >
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {pending.map((h) => {
          const label = fieldLabel(h.field);
          return (
            <li key={h.field}>
              <Notice tone="warn" className="my-0">
                <p className="m-0 font-semibold">{label}</p>
                {changeLines(h).map((line) => (
                  <p key={line} className="m-0 text-sm">
                    {line}
                  </p>
                ))}
                <p className="m-0 text-xs text-console-muted">
                  Proposed by Kaiju{h.author.name ? ` for ${h.author.name}` : ""}.
                </p>
                <div className="mt-1 flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy}
                    aria-label={`Confirm the change to ${label}`}
                    onClick={() => void decide(h.field, "confirm")}
                  >
                    Confirm
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    aria-label={`Dismiss the change to ${label}`}
                    onClick={() => void decide(h.field, "dismiss")}
                  >
                    Dismiss
                  </Button>
                </div>
                {failed?.field === h.field && <ErrorNotice error={failed.error} />}
              </Notice>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
