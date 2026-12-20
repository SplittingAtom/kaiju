"use client";

import type { ElicitationField } from "@kaiju/protocol";
import { fieldLabel, type FormValue, type FormValues } from "../../lib/chat/elicitation";
import { visible } from "../../lib/security/visible";
import chat from "./chat.module.css";
import styles from "./elicitation.module.css";

const INPUT_TYPE: Record<NonNullable<ElicitationField["format"]>, string> = {
  email: "email",
  uri: "url",
  date: "date",
  "date-time": "datetime-local",
};

interface FieldProps {
  readonly field: ElicitationField;
  readonly id: string;
  readonly value: FormValue | undefined;
  readonly disabled: boolean;
  onChange(value: FormValue): void;
}

/** The label text: the connector's words, invisible characters escaped; required marked. */
function LabelText({ field }: { readonly field: ElicitationField }) {
  return (
    <span className={styles.label}>
      {visible(fieldLabel(field))}
      {field.required && " (required)"}
    </span>
  );
}

function Help({ field, id }: { readonly field: ElicitationField; readonly id: string }) {
  if (field.description === undefined) return null;
  return (
    <span id={id} className={chat.hint}>
      {visible(field.description)}
    </span>
  );
}

function MultiSelect({ field, id, value, disabled, onChange }: FieldProps) {
  const picked = Array.isArray(value) ? (value as readonly string[]) : [];
  const toggle = (option: string, on: boolean) =>
    onChange(on ? [...picked, option] : picked.filter((v) => v !== option));
  return (
    <fieldset
      className={styles.field}
      aria-describedby={field.description === undefined ? undefined : `${id}-help`}
    >
      <legend>
        <LabelText field={field} />
      </legend>
      <Help field={field} id={`${id}-help`} />
      {(field.options ?? []).map((o) => (
        <label key={o.value}>
          <input
            type="checkbox"
            checked={picked.includes(o.value)}
            disabled={disabled}
            onChange={(e) => toggle(o.value, e.target.checked)}
          />{" "}
          {visible(o.label)}
        </label>
      ))}
    </fieldset>
  );
}

function Control({ field, id, value, disabled, onChange }: FieldProps) {
  const describedBy = field.description === undefined ? undefined : `${id}-help`;
  const common = {
    id,
    disabled,
    required: field.required,
    "aria-describedby": describedBy,
  };
  if (field.kind === "boolean") {
    return (
      <input
        {...common}
        required={false}
        type="checkbox"
        checked={value === true}
        onChange={(e) => onChange(e.target.checked)}
      />
    );
  }
  const text = typeof value === "string" ? value : "";
  if (field.kind === "select") {
    return (
      <select {...common} value={text} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {(field.options ?? []).map((o) => (
          <option key={o.value} value={o.value}>
            {visible(o.label)}
          </option>
        ))}
      </select>
    );
  }
  const numeric = field.kind === "number" || field.kind === "integer";
  return (
    <input
      {...common}
      type={numeric ? "number" : field.format === undefined ? "text" : INPUT_TYPE[field.format]}
      value={text}
      onChange={(e) => onChange(e.target.value)}
      {...(numeric
        ? { step: field.kind === "integer" ? 1 : "any", min: field.minimum, max: field.maximum }
        : { minLength: field.min_length, maxLength: field.max_length })}
    />
  );
}

/**
 * The connector's form (KOBE-986): one labelled control per field, its description as help text.
 * Text and numbers stay as typed; `formContent` turns them into the answer.
 */
export function ElicitationForm({
  ids,
  fields,
  values,
  disabled,
  onChange,
}: {
  readonly ids: string;
  readonly fields: readonly ElicitationField[];
  readonly values: FormValues;
  readonly disabled: boolean;
  onChange(name: string, value: FormValue): void;
}) {
  return (
    <div className={styles.fields}>
      {fields.map((field) => {
        const id = `${ids}-f-${field.name}`;
        const props: FieldProps = {
          field,
          id,
          value: values[field.name],
          disabled,
          onChange: (v) => onChange(field.name, v),
        };
        if (field.kind === "multiselect") return <MultiSelect key={field.name} {...props} />;
        return (
          <div key={field.name} className={styles.field}>
            <label htmlFor={id}>
              <LabelText field={field} />
            </label>
            <Help field={field} id={`${id}-help`} />
            <Control {...props} />
          </div>
        );
      })}
    </div>
  );
}
