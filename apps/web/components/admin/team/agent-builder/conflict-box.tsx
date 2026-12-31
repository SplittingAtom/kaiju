"use client";

import type { FormState } from "../../../../lib/admin/agent-builder/form-model";
import { Button, Notice } from "../../../ui/console";
import type { Baseline } from "./builder-model";

type ConflictField = keyof FormState | "prompt" | "memory";

const LABELS: Readonly<Record<ConflictField, string>> = {
  name: "Name",
  role: "Role",
  description: "Description",
  icon: "Icon",
  model: "Model",
  approvalMode: "Approval mode",
  codemode: "Codemode",
  skills: "Skills",
  skillsExclusive: "Use only the listed skills",
  connectors: "Connectors",
  connectorsAll: "Use every connector",
  toolsAllow: "Allowed tools",
  toolsDeny: "Denied tools",
  starters: "Conversation starters",
  prompt: "System prompt",
  memory: "Memory in the draft",
};

const valueOf = (b: Baseline, field: ConflictField): string | boolean =>
  field === "prompt"
    ? b.prompt
    : field === "memory"
      ? (b.memory ?? "as the published version")
      : b.form[field];

/** The fields where `mine` (the unsaved edit) differs from `current` (the draft as saved now). */
export function conflictFields(mine: Baseline, current: Baseline): ConflictField[] {
  return (Object.keys(LABELS) as ConflictField[]).filter(
    (f) => valueOf(mine, f) !== valueOf(current, f),
  );
}

/** `base` with `field` taken from `mine`. */
export function withField(base: Baseline, mine: Baseline, field: ConflictField): Baseline {
  if (field === "prompt") return { ...base, prompt: mine.prompt };
  if (field === "memory") return { ...base, memory: mine.memory };
  return { ...base, form: { ...base.form, [field]: mine.form[field] } };
}

const shown = (v: string | boolean): string =>
  typeof v === "boolean" ? (v ? "On" : "Off") : v === "" ? "(empty)" : v;

/**
 * A stale save (KOBE-1031, spec 5.1, AB-15): someone changed the draft first, so the save changed
 * nothing and the editor now shows the current draft. Each value you had changed is kept here to
 * **Re-apply** (back into the form, to save again) or **Drop**. No locks.
 */
export function ConflictBox({
  mine,
  current,
  fields,
  onReapply,
  onDrop,
}: {
  readonly mine: Baseline;
  readonly current: Baseline;
  readonly fields: readonly ConflictField[];
  readonly onReapply: (field: ConflictField) => void;
  readonly onDrop: (field: ConflictField) => void;
}) {
  if (fields.length === 0) return null;
  return (
    <Notice tone="warn">
      <p>
        Someone else changed this agent before your save, so nothing was saved. The editor shows the
        current draft; your unsaved changes are kept below.
      </p>
      <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0" aria-label="Your unsaved changes">
        {fields.map((f) => (
          <li key={f} className="rounded-md border border-console-border p-2">
            <p className="m-0 text-sm font-semibold">{LABELS[f]}</p>
            <p className="m-0 text-sm">
              Yours: <span className="whitespace-pre-wrap">{shown(valueOf(mine, f))}</span>
            </p>
            <p className="m-0 text-sm text-console-muted">
              Now: <span className="whitespace-pre-wrap">{shown(valueOf(current, f))}</span>
            </p>
            <div className="mt-1 flex flex-wrap gap-2">
              <Button
                size="sm"
                aria-label={`Re-apply your ${LABELS[f]}`}
                onClick={() => onReapply(f)}
              >
                Re-apply
              </Button>
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Drop your ${LABELS[f]}`}
                onClick={() => onDrop(f)}
              >
                Drop
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

export type { ConflictField };
