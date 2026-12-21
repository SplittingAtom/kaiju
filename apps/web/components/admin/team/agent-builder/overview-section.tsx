"use client";

import type { ReactNode } from "react";
import type { FieldErrors, FormState } from "../../../../lib/admin/agent-builder/form-model";
import { Field, TextInput } from "../../../ui/console";
import { DangerousBadge } from "./dangerous-badge";
import { useFieldGrid } from "./editor-layout";
import { fieldError } from "./field-errors";
import { IconPicker } from "./icon-picker";
import { IconSuggestions } from "./icon-suggestions";

type TextKey = "name" | "role" | "description";

const TEXT_FIELDS: readonly { key: TextKey; label: string; hint?: string; wide?: boolean }[] = [
  { key: "name", label: "Name" },
  { key: "role", label: "Role", hint: "One line on what the agent is for.", wide: true },
  { key: "description", label: "Description", wide: true },
];

/** Who owns the agent and where it stands (KOBE-1031, spec AB-11's Owner and Status). */
export interface AgentStanding {
  readonly scope: "team" | "personal" | "gallery";
  readonly currentVersion: number | null;
  readonly suspended: boolean;
  readonly archived: boolean;
  readonly dangerous: boolean;
}

const OWNER_TEXT: Readonly<Record<AgentStanding["scope"], string>> = {
  personal: "Personal",
  team: "Team",
  gallery: "Gallery",
};

const OWNER_HINT: Readonly<Record<AgentStanding["scope"], string>> = {
  personal: "Only you edit it.",
  team: "Its creator and the Workspace's admins edit it.",
  gallery: "Site admins edit it; every Workspace can use it.",
};

/** Owner and Status as a description list: words, not colour alone. */
function Standing({ standing }: { readonly standing: AgentStanding }) {
  const status = [
    standing.currentVersion === null
      ? "Draft, never published"
      : `Published v${standing.currentVersion}`,
    ...(standing.suspended ? ["Suspended"] : []),
    ...(standing.archived ? ["Archived"] : []),
  ];
  return (
    <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
      <dt className="font-medium">Owner</dt>
      <dd className="m-0">
        <span>{OWNER_TEXT[standing.scope]}</span>
        <span className="text-console-muted"> · {OWNER_HINT[standing.scope]}</span>
      </dd>
      <dt className="font-medium">Status</dt>
      <dd className="m-0 flex flex-wrap items-center gap-2">
        {status.map((s) => (
          <span key={s}>{s}</span>
        ))}
        {standing.dangerous && <DangerousBadge />}
      </dd>
    </dl>
  );
}

/**
 * The editor's Overview section (KOBE-1031, spec AB-11): the slug (a new agent's, given by the
 * page), name, role, description and icon, then the agent's owner and status once it exists.
 */
export function OverviewFields({
  form,
  errors,
  readOnly,
  slugField,
  standing,
  standingActions,
  onChange,
}: {
  readonly form: FormState;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
  /** A new agent's slug field; absent once the agent exists (the slug is permanent). */
  readonly slugField?: ReactNode;
  /** Owner and status; absent for an agent not created yet. */
  readonly standing?: AgentStanding | undefined;
  /** Beside the status: Schedule this agent (KOBE-1035, once published). */
  readonly standingActions?: ReactNode;
  readonly onChange: (next: FormState) => void;
}) {
  const { grid, wide } = useFieldGrid();
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    onChange({ ...form, [key]: value });
  return (
    <>
      {standing && (
        <div className="my-4">
          <Standing standing={standing} />
          {standingActions && <div className="mt-2 flex flex-wrap gap-2">{standingActions}</div>}
        </div>
      )}
      {slugField}
      <div className={grid}>
        {TEXT_FIELDS.map(({ key, label, hint, wide: spans }) => (
          <Field
            key={key}
            label={label}
            hint={hint}
            error={fieldError(errors[key])}
            className={spans ? wide : ""}
          >
            <TextInput
              type="text"
              value={form[key]}
              readOnly={readOnly}
              className="w-full read-only:bg-console-panel"
              onChange={(e) => set(key, e.target.value)}
            />
          </Field>
        ))}
        <div className="flex flex-col gap-2">
          <IconPicker
            value={form.icon}
            readOnly={readOnly}
            error={fieldError(errors.icon)}
            onChange={(icon) => set("icon", icon)}
          />
          {!readOnly && (
            <IconSuggestions
              texts={[form.name, form.role, form.description]}
              current={form.icon}
              onChoose={(icon) => set("icon", icon)}
            />
          )}
        </div>
      </div>
    </>
  );
}
