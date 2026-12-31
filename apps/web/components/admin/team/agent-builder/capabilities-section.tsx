"use client";

import { useId } from "react";
import { AGENT_APPROVAL_MODES, DANGEROUS_APPROVAL_MODE } from "@kaiju/agent-file";
import {
  splitLines,
  type FieldErrors,
  type FormState,
} from "../../../../lib/admin/agent-builder/form-model";
import { Checkbox, Field, Notice, Select } from "../../../ui/console";
import { useResource } from "../../use-resource";
import { useBuilderSources } from "./builder-sources";
import { ConnectorTools } from "./connector-tools";
import { useFieldGrid } from "./editor-layout";
import { fieldError } from "./field-errors";
import { ModelField } from "./model-field";
import { PickList } from "./pick-list";

const MODE_LABELS = {
  "ask-on-write": "Ask on write",
  "ask-all": "Ask for every tool",
  auto: "Auto (allow-listed tools only)",
  dangerous: "Dangerous (allowed tools run without asking)",
} as const;

/**
 * Who may choose Dangerous (AC1): team admins and site admins; for a gallery agent, site admins
 * where the site policy allows it (KOBE-494). The server enforces it.
 */
export function useMayChooseDangerous(): boolean {
  return useBuilderSources().mayDangerous;
}

/**
 * The editor's Capabilities section (KOBE-1031, spec AB-11; the fields of KOBE-476's Behaviour
 * tab but the starters): model, approval mode (Dangerous for admins only), Codemode (KOBE-1076), the Skills picker and
 * its switch, and the Connectors with their Allowed / Denied tools. Errors come from the
 * agent-file schema, as before. The page adds what is not a draft field below (memory, skill
 * versions).
 */
export function CapabilitiesFields({
  form,
  errors,
  readOnly,
  onChange,
}: {
  readonly form: FormState;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
  readonly onChange: (next: FormState) => void;
}) {
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    onChange({ ...form, [key]: value });
  const mayDangerous = useMayChooseDangerous();
  const { grid, wide } = useFieldGrid();
  const codemodeHint = useId();
  const dangerous = form.approvalMode === DANGEROUS_APPROVAL_MODE;
  // A stored Dangerous mode stays visible to a non-admin (so opening never changes it).
  const modes = AGENT_APPROVAL_MODES.filter(
    (m) => m !== DANGEROUS_APPROVAL_MODE || mayDangerous || dangerous,
  );
  return (
    <div className={grid}>
      <ModelField
        form={form}
        errors={errors}
        readOnly={readOnly}
        onChange={(model) => set("model", model)}
      />
      <Field
        label="Approval mode"
        hint="Never looser than the team's floor."
        error={fieldError(errors.approvalMode)}
      >
        <Select
          className="w-full"
          value={form.approvalMode}
          disabled={readOnly}
          onChange={(e) => set("approvalMode", e.target.value as FormState["approvalMode"])}
        >
          <option value="">Team default</option>
          {modes.map((mode) => (
            <option key={mode} value={mode}>
              {MODE_LABELS[mode]}
            </option>
          ))}
        </Select>
      </Field>
      {dangerous && (
        <Notice tone="warn" className={`${wide} my-0`}>
          <p className="m-0">
            <strong>Dangerous mode:</strong> this agent runs its allowed tools without asking for
            approval. Denied tools, site and team rules, connector exposure and the sandbox still
            apply, and every call it allows is audited.
            {!mayDangerous && " Only site and team admins can save an agent in this mode."}
          </p>
        </Notice>
      )}
      <div className={wide}>
        <Checkbox
          checked={form.codemode}
          aria-describedby={codemodeHint}
          disabled={readOnly}
          onChange={(e) => set("codemode", e.target.checked)}
          label="Codemode: let the agent write scripts that call its tools"
        />
        <p id={codemodeHint} className="text-muted-foreground m-0 mt-1 ps-6 text-sm">
          One script can make many tool calls, which saves the agent steps. Each call is still
          allowed, asked about or denied on its own, exactly as without a script. Off by default.
        </p>
      </div>
      <div className={wide}>
        <SkillsField form={form} errors={errors} readOnly={readOnly} onChange={onChange} />
      </div>
      <Checkbox
        className={wide}
        checked={form.skillsExclusive}
        disabled={readOnly}
        onChange={(e) => set("skillsExclusive", e.target.checked)}
        label="Use only the listed skills (none of the user's own)"
      />
      <div className={`${wide} flex flex-col gap-4`}>
        <ConnectorTools form={form} errors={errors} readOnly={readOnly} onChange={onChange} />
      </div>
    </div>
  );
}

/** Skills picker: the skills this member can use in the team, or any name typed in. */
function SkillsField({
  form,
  errors,
  readOnly,
  onChange,
}: {
  readonly form: FormState;
  readonly errors: FieldErrors;
  readonly readOnly: boolean;
  readonly onChange: (next: FormState) => void;
}) {
  const sources = useBuilderSources();
  const { state } = useResource(sources.skills);
  const names =
    state.status === "ready"
      ? [...state.data.personal, ...state.data.team, ...state.data.catalog].map((s) => s.name)
      : [];
  const options = [...new Set(names)].sort().map((n) => ({ value: n, label: n }));
  return (
    <PickList
      legend="Skills"
      hint="Skills the agent loads; pick from yours and the team's, or type a skill name."
      chosen={splitLines(form.skills)}
      options={options}
      noun="skill"
      readOnly={readOnly}
      error={fieldError(errors.skills)}
      allowTyped
      onChange={(next) => onChange({ ...form, skills: next.join("\n") })}
    />
  );
}
