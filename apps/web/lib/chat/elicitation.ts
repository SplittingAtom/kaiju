/**
 * Connector input requests (KOBE-986, MCP elicitation): the card's form values, the answer built
 * from them, and the words for how a request was answered. Pure; the card is
 * `components/chat/elicitation-card.tsx`.
 */
import type {
  ElicitationAction,
  ElicitationContent,
  ElicitationField,
  ElicitationReason,
  KaijuEventPayload,
} from "@kaiju/protocol";

type Resolved = KaijuEventPayload<"elicitation.resolved">;

/** What the form's inputs hold: text and numbers as typed, checkboxes, picked options. */
export type FormValue = string | boolean | readonly string[];
export type FormValues = Readonly<Record<string, FormValue>>;

/** The field's label: its title, else its name. */
export function fieldLabel(field: ElicitationField): string {
  return field.title ?? field.name;
}

function initialValue(field: ElicitationField): FormValue {
  const d = field.default;
  switch (field.kind) {
    case "boolean":
      return d === true;
    case "multiselect":
      return Array.isArray(d) ? d : [];
    default:
      return d === undefined || Array.isArray(d) || typeof d === "boolean" ? "" : String(d);
  }
}

/** The form's starting values, from each field's default. */
export function initialValues(fields: readonly ElicitationField[]): FormValues {
  return Object.fromEntries(fields.map((f) => [f.name, initialValue(f)]));
}

type Checked<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };

function checkNumber(field: ElicitationField, raw: string): Checked<number> {
  const n = Number(raw);
  if (!Number.isFinite(n)) return { ok: false, why: "enter a number" };
  if (field.kind === "integer" && !Number.isInteger(n)) {
    return { ok: false, why: "enter a whole number" };
  }
  if (field.minimum !== undefined && n < field.minimum) {
    return { ok: false, why: `at least ${field.minimum}` };
  }
  if (field.maximum !== undefined && n > field.maximum) {
    return { ok: false, why: `at most ${field.maximum}` };
  }
  return { ok: true, value: n };
}

function checkText(field: ElicitationField, raw: string): Checked<string> {
  const value = field.format === "date-time" ? isoOf(raw) : raw;
  if (value === undefined) return { ok: false, why: "enter a date and time" };
  if (field.min_length !== undefined && raw.length < field.min_length) {
    return { ok: false, why: `at least ${field.min_length} characters` };
  }
  if (field.max_length !== undefined && raw.length > field.max_length) {
    return { ok: false, why: `at most ${field.max_length} characters` };
  }
  return { ok: true, value };
}

/** A `datetime-local` input's value as an ISO timestamp (the connector expects date-time). */
function isoOf(local: string): string | undefined {
  const t = Date.parse(local);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

function checkItems(field: ElicitationField, items: readonly string[]): Checked<string[]> {
  if (field.min_items !== undefined && items.length < field.min_items) {
    return { ok: false, why: `pick at least ${field.min_items}` };
  }
  if (field.max_items !== undefined && items.length > field.max_items) {
    return { ok: false, why: `pick at most ${field.max_items}` };
  }
  return { ok: true, value: [...items] };
}

/** One field's answer, `undefined` for an empty optional field. */
function fieldContent(
  field: ElicitationField,
  value: FormValue | undefined,
): Checked<ElicitationContent[string] | undefined> {
  if (field.kind === "boolean") return { ok: true, value: value === true };
  if (field.kind === "multiselect") {
    const items = Array.isArray(value) ? (value as readonly string[]) : [];
    if (items.length === 0)
      return field.required ? { ok: false, why: "required" } : { ok: true, value: undefined };
    return checkItems(field, items);
  }
  const raw = typeof value === "string" ? value : "";
  if (raw.trim() === "") {
    return field.required ? { ok: false, why: "required" } : { ok: true, value: undefined };
  }
  if (field.kind === "number" || field.kind === "integer") return checkNumber(field, raw.trim());
  return checkText(field, raw);
}

export type FormAnswer =
  | { readonly ok: true; readonly content: ElicitationContent }
  | { readonly ok: false; readonly message: string };

/** The accepted answer's content, or the first field that needs fixing (label: reason). */
export function formContent(fields: readonly ElicitationField[], values: FormValues): FormAnswer {
  const content: Record<string, ElicitationContent[string]> = {};
  for (const field of fields) {
    const checked = fieldContent(field, values[field.name]);
    if (!checked.ok) return { ok: false, message: `${fieldLabel(field)}: ${checked.why}.` };
    if (checked.value !== undefined) content[field.name] = checked.value;
  }
  return { ok: true, content };
}

const DONE: Record<ElicitationAction, string> = {
  accept: "accepted",
  decline: "declined",
  cancel: "cancelled",
};

function refusal(connector: string, reason: ElicitationReason | undefined, done: string): string {
  switch (reason) {
    case "secret_fields":
      return `${connector} asked for a password or other secret. Kaiju ${done}: connectors should use their own sign-in, or ask on a page of their own.`;
    case "url_not_allowed":
      return `${connector} asked you to open a page Kaiju does not allow (not https, or not on the connector's own domain or an allowed origin). Kaiju ${done} it.`;
    case "unsupported_request":
      return `${connector} asked for input in a form Kaiju cannot show. Kaiju ${done} it.`;
    case "unattended":
      return `${connector} asked for input during a run nobody was watching. Kaiju ${done} it.`;
    case "not_shown":
      return `${connector} asked for input, but Kaiju could not show the request. Kaiju ${done} it.`;
    case "remembered_approval":
      return "Accepted by your remembered approval.";
    case "allow_rule":
      return "Accepted by a team allow rule.";
    case undefined:
      return `Kaiju ${done} ${connector}'s request for input.`;
  }
}

/** What the card says once a request is answered (`reader`: the viewer is not the owner). */
export function outcomeText(resolved: Resolved, reader: boolean): string {
  const done = DONE[resolved.action];
  switch (resolved.by) {
    case "member":
      return reader ? `The conversation's owner ${done}.` : `You ${done}.`;
    case "timeout":
      return "Declined: no answer within the time limit.";
    case "run_ended":
      return "Cancelled: the run or the tool call ended first.";
    case "rule":
    case "kaiju":
      return refusal(resolved.connector, resolved.reason, done);
  }
}

/** The link is one the card may offer: an absolute https URL (the server checked its origin). */
export function safeHttpsUrl(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    return new URL(url).protocol === "https:" ? url : undefined;
  } catch {
    return undefined;
  }
}
