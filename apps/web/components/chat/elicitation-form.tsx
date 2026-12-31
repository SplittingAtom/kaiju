"use client";

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { ElicitationField } from "@kaiju/protocol";
import { fieldLabel, type FormValue, type FormValues } from "../../lib/chat/elicitation";
import { visible } from "../../lib/security/visible";
import { cn } from "../../lib/utils";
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

/** One choice of a {@link ChoiceGroup}: its label and an optional description line. */
export interface ChoiceOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string | undefined;
}

/** The "Other" choice of a {@link ChoiceGroup}: a last option whose text box it enables. */
export interface OtherChoice {
  readonly on: boolean;
  readonly text: string;
  readonly maxLength: number;
  /** The text box's accessible name ("Other answer for …"). */
  readonly label: string;
  onChange(on: boolean, text: string): void;
}

/**
 * A group of radio buttons or checkboxes (KOBE-986, extended for `ask_user` by KOBE-1171): a
 * `fieldset` with the question as its `legend`, each option's label and description line, and an
 * optional "Other" with a text box it enables and focuses. Native inputs, so arrow keys move in a
 * radio group and Space toggles a checkbox. Input values are indexes: no option value reaches the
 * page.
 */
export function ChoiceGroup({
  id,
  legend,
  help,
  error,
  type,
  options,
  picked,
  other,
  disabled,
  onPick,
}: {
  readonly id: string;
  readonly legend: ReactNode;
  readonly help?: ReactNode;
  /** Why the answer does not fit yet, linked to the group with `aria-describedby`. */
  readonly error?: string | undefined;
  readonly type: "radio" | "checkbox";
  readonly options: readonly ChoiceOption[];
  readonly picked: readonly string[];
  readonly other?: OtherChoice | undefined;
  readonly disabled: boolean;
  onPick(values: readonly string[]): void;
}) {
  const otherBox = useRef<HTMLInputElement>(null);
  const focusOther = useRef(false);
  useEffect(() => {
    if (other?.on && focusOther.current) otherBox.current?.focus();
    focusOther.current = false;
  }, [other?.on]);
  const radio = type === "radio";
  const pick = (value: string, on: boolean) => {
    if (radio) {
      onPick([value]);
      if (other?.on) other.onChange(false, other.text);
      return;
    }
    onPick(on ? [...picked, value] : picked.filter((v) => v !== value));
  };
  const setOther = (on: boolean) => {
    if (!other) return;
    focusOther.current = on;
    if (radio && on) onPick([]);
    other.onChange(on, other.text);
  };
  const describedBy =
    [help === undefined ? undefined : `${id}-help`, error === undefined ? undefined : `${id}-error`]
      .filter((x) => x !== undefined)
      .join(" ") || undefined;
  return (
    <fieldset className={styles.field} aria-describedby={describedBy}>
      <legend className={styles.legend}>{legend}</legend>
      {help !== undefined && (
        <span id={`${id}-help`} className={chat.hint}>
          {help}
        </span>
      )}
      {options.map((o, i) => (
        <label key={o.value} className={styles.choice}>
          <input
            type={type}
            name={id}
            value={String(i)}
            checked={picked.includes(o.value) && !(radio && other?.on === true)}
            disabled={disabled}
            onChange={(e) => pick(o.value, e.target.checked)}
          />
          <span>
            {visible(o.label)}
            {o.description !== undefined && (
              <span className={cn(chat.hint, styles.choiceDescription)}>
                {visible(o.description)}
              </span>
            )}
          </span>
        </label>
      ))}
      {other && (
        <div className={styles.other}>
          <label className={styles.choice}>
            <input
              type={type}
              name={id}
              value="other"
              checked={other.on}
              disabled={disabled}
              onChange={(e) => setOther(e.target.checked)}
            />
            <span>Other</span>
          </label>
          <input
            ref={otherBox}
            type="text"
            aria-label={other.label}
            value={other.text}
            maxLength={other.maxLength}
            disabled={disabled || !other.on}
            onChange={(e) => other.onChange(other.on, e.target.value)}
            onKeyDown={noEnterSubmit}
          />
        </div>
      )}
      {error !== undefined && (
        <span id={`${id}-error`} className={chat.errorText}>
          {error}
        </span>
      )}
    </fieldset>
  );
}

/** Enter in a one-line box never sends the card (§10): only its button does. */
export function noEnterSubmit(e: KeyboardEvent<HTMLInputElement>): void {
  if (e.key === "Enter") e.preventDefault();
}

function MultiSelect({ field, id, value, disabled, onChange }: FieldProps) {
  const picked = Array.isArray(value) ? (value as readonly string[]) : [];
  return (
    <ChoiceGroup
      id={id}
      legend={<LabelText field={field} />}
      help={field.description === undefined ? undefined : visible(field.description)}
      type="checkbox"
      options={field.options ?? []}
      picked={picked}
      disabled={disabled}
      onPick={(values) => onChange(values)}
    />
  );
}

/** The longest single-choice list shown as radio buttons; a longer one is a dropdown (KOBE-1052). */
export const RADIO_OPTIONS_MAX = 5;

/** The form's value for an unanswered single choice; `formContent` leaves it out. */
const NO_ANSWER = "";

/**
 * Whether a single choice is short enough for radio buttons. A list with an empty option value
 * stays a dropdown: that value already means "no answer" in the form.
 */
function asRadios(field: ElicitationField): boolean {
  const options = field.options ?? [];
  return (
    field.kind === "select" &&
    options.length > 0 &&
    options.length <= RADIO_OPTIONS_MAX &&
    options.every((o) => o.value !== NO_ANSWER)
  );
}

/** A short single choice; an optional one ends with "No answer", as a radio cannot be unpicked. */
function SingleChoice({ field, id, value, disabled, onChange }: FieldProps) {
  const options = field.options ?? [];
  return (
    <ChoiceGroup
      id={id}
      legend={<LabelText field={field} />}
      help={field.description === undefined ? undefined : visible(field.description)}
      type="radio"
      options={field.required ? options : [...options, { value: NO_ANSWER, label: "No answer" }]}
      picked={[typeof value === "string" ? value : NO_ANSWER]}
      disabled={disabled}
      onPick={(values) => onChange(values[0] ?? NO_ANSWER)}
    />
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
        if (asRadios(field)) return <SingleChoice key={field.name} {...props} />;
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
