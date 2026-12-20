import {
  ELICITATION_FIELDS_MAX,
  ELICITATION_MESSAGE_MAX,
  ELICITATION_OPTIONS_MAX,
  ELICITATION_TEXT_MAX,
  ELICITATION_URL_MAX,
  elicitationFieldSchema,
  type ElicitationContent,
  type ElicitationField,
  type ElicitationValue,
} from "@kaiju/protocol";

/**
 * KOBE-986: what a connector's `elicitation/create` asks, as the card shows it. MCP restricts a
 * form to one flat object of primitive properties (strings with an optional format, numbers,
 * booleans, single and multiple choice); anything else is `unsupported`. A field that looks like a
 * secret is refused whole (EL-3): connectors sign in through the connector's own sign-in, or ask on
 * a page of their own (URL mode), never through a Kaiju form.
 */
export type ParsedRequest =
  | {
      readonly ok: true;
      readonly mode: "form";
      readonly message: string;
      readonly fields: readonly ElicitationField[];
    }
  | { readonly ok: true; readonly mode: "url"; readonly message: string; readonly url: string }
  | { readonly ok: false; readonly reason: "unsupported_request" | "secret_fields" };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const text = (v: unknown, max: number): string | undefined =>
  typeof v === "string" ? v.slice(0, max) : undefined;

/** One-word pieces of a name or title: `apiKey`, `api_key`, `API key` → `api`, `key`. */
function words(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "");
}

const SECRET_WORDS: ReadonlySet<string> = new Set([
  "password",
  "passwd",
  "passphrase",
  "passcode",
  "secret",
  "token",
  "apikey",
  "credential",
  "credentials",
  "otp",
  "mfa",
  "2fa",
]);
const SECRET_PAIRS: ReadonlySet<string> = new Set([
  "api key",
  "access key",
  "private key",
  "secret key",
  "client secret",
  "auth code",
  "security code",
]);

/** EL-3: whether a field name, title or format looks like a password, token, key or secret. */
export function looksSecret(name: string, schema: Record<string, unknown>): boolean {
  if (schema.format === "password" || schema.writeOnly === true) return true;
  for (const label of [name, text(schema.title, 200) ?? ""]) {
    const w = words(label);
    if (w.some((x) => SECRET_WORDS.has(x))) return true;
    for (let i = 0; i + 1 < w.length; i += 1) {
      if (SECRET_PAIRS.has(`${w[i]} ${w[i + 1]}`)) return true;
    }
  }
  return false;
}

type Option = { value: string; label: string };

function enumOptions(schema: Record<string, unknown>): Option[] | undefined {
  if (Array.isArray(schema.enum)) {
    const names = Array.isArray(schema.enumNames) ? schema.enumNames : [];
    if (!schema.enum.every((v) => typeof v === "string")) return undefined;
    return (schema.enum as string[]).map((value, i) => ({
      value,
      label: typeof names[i] === "string" ? (names[i] as string) : value,
    }));
  }
  const titled = Array.isArray(schema.oneOf) ? schema.oneOf : schema.anyOf;
  if (Array.isArray(titled)) {
    const options: Option[] = [];
    for (const o of titled) {
      if (!isObject(o) || typeof o.const !== "string") return undefined;
      options.push({ value: o.const, label: typeof o.title === "string" ? o.title : o.const });
    }
    return options;
  }
  return undefined;
}

const finite = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const count = (v: unknown, max: number): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? v : undefined;

/** One property as a card field, or undefined when Kaiju cannot show it. */
function fieldOf(
  name: string,
  schema: Record<string, unknown>,
  required: boolean,
): ElicitationField | undefined {
  const base = {
    name,
    required,
    ...(text(schema.title, 200) === undefined ? {} : { title: text(schema.title, 200) }),
    ...(text(schema.description, 1000) === undefined
      ? {}
      : { description: text(schema.description, 1000) }),
  };
  const options = enumOptions(schema);
  let field: Record<string, unknown> | undefined;
  switch (schema.type) {
    case "string": {
      if (options !== undefined) {
        field = { ...base, kind: "select", options, default: schema.default };
        break;
      }
      const format =
        typeof schema.format === "string" &&
        ["email", "uri", "date", "date-time"].includes(schema.format)
          ? schema.format
          : undefined;
      field = {
        ...base,
        kind: "text",
        format,
        min_length: count(schema.minLength, ELICITATION_TEXT_MAX),
        max_length: count(schema.maxLength, ELICITATION_TEXT_MAX) || undefined,
        default: schema.default,
      };
      break;
    }
    case "number":
    case "integer":
      field = {
        ...base,
        kind: schema.type,
        minimum: finite(schema.minimum),
        maximum: finite(schema.maximum),
        default: schema.default,
      };
      break;
    case "boolean":
      field = { ...base, kind: "boolean", default: schema.default };
      break;
    case "array": {
      const items = isObject(schema.items) ? enumOptions(schema.items) : undefined;
      if (items === undefined) return undefined;
      field = {
        ...base,
        kind: "multiselect",
        options: items,
        min_items: count(schema.minItems, ELICITATION_OPTIONS_MAX),
        max_items: count(schema.maxItems, ELICITATION_OPTIONS_MAX) || undefined,
        default: schema.default,
      };
      break;
    }
    default:
      return undefined;
  }
  const defined = Object.fromEntries(Object.entries(field).filter(([, v]) => v !== undefined));
  const parsed = elicitationFieldSchema.safeParse(defined);
  if (parsed.success) return parsed.data;
  // A default that does not fit is dropped rather than refusing the form.
  const { default: _dropped, ...rest } = defined;
  const again = elicitationFieldSchema.safeParse(rest);
  return again.success ? again.data : undefined;
}

/** The connector's `elicitation/create` params as a card, or why Kaiju will not show it. */
export function parseElicitation(request: unknown): ParsedRequest {
  if (!isObject(request) || request.method !== "elicitation/create" || !isObject(request.params)) {
    return { ok: false, reason: "unsupported_request" };
  }
  const params = request.params;
  const message = text(params.message, ELICITATION_MESSAGE_MAX);
  if (message === undefined) return { ok: false, reason: "unsupported_request" };
  if (params.mode === "url") {
    if (typeof params.url !== "string" || params.url.length > ELICITATION_URL_MAX) {
      return { ok: false, reason: "unsupported_request" };
    }
    return { ok: true, mode: "url", message, url: params.url };
  }
  if (params.mode !== undefined && params.mode !== "form") {
    return { ok: false, reason: "unsupported_request" };
  }
  const schema = params.requestedSchema;
  if (!isObject(schema) || schema.type !== "object") {
    return { ok: false, reason: "unsupported_request" };
  }
  const properties = schema.properties ?? {};
  if (!isObject(properties)) return { ok: false, reason: "unsupported_request" };
  const names = Object.keys(properties);
  if (names.length > ELICITATION_FIELDS_MAX) return { ok: false, reason: "unsupported_request" };
  const required = new Set(
    Array.isArray(schema.required) ? schema.required.filter((r) => typeof r === "string") : [],
  );
  const fields: ElicitationField[] = [];
  for (const name of names) {
    const property = properties[name];
    if (!isObject(property)) return { ok: false, reason: "unsupported_request" };
    if (looksSecret(name, property)) return { ok: false, reason: "secret_fields" };
    const field = fieldOf(name, property, required.has(name));
    if (field === undefined) return { ok: false, reason: "unsupported_request" };
    fields.push(field);
  }
  return { ok: true, mode: "form", message, fields };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function textOk(field: ElicitationField, value: string): boolean {
  if (field.min_length !== undefined && value.length < field.min_length) return false;
  if (field.max_length !== undefined && value.length > field.max_length) return false;
  switch (field.format) {
    case "email":
      return EMAIL.test(value);
    case "uri":
      return URL.canParse(value);
    case "date":
      return DATE.test(value) && !Number.isNaN(Date.parse(value));
    case "date-time":
      return !Number.isNaN(Date.parse(value)) && value.includes("T");
    default:
      return true;
  }
}

function valueOk(field: ElicitationField, value: ElicitationValue): boolean {
  const values = new Set((field.options ?? []).map((o) => o.value));
  switch (field.kind) {
    case "text":
      return typeof value === "string" && textOk(field, value);
    case "number":
    case "integer":
      return (
        typeof value === "number" &&
        (field.kind === "number" || Number.isInteger(value)) &&
        (field.minimum === undefined || value >= field.minimum) &&
        (field.maximum === undefined || value <= field.maximum)
      );
    case "boolean":
      return typeof value === "boolean";
    case "select":
      return typeof value === "string" && values.has(value);
    case "multiselect":
      return (
        Array.isArray(value) &&
        new Set(value).size === value.length &&
        value.every((v) => values.has(v)) &&
        (field.min_items === undefined || value.length >= field.min_items) &&
        (field.max_items === undefined || value.length <= field.max_items)
      );
  }
}

/**
 * The member's accepted answer checked against the fields the card showed: every required field
 * answered, every value of its field's kind and bounds, no other keys. An empty text counts as
 * not answered.
 */
export function checkContent(
  fields: readonly ElicitationField[],
  content: ElicitationContent,
): { readonly ok: true; readonly content: ElicitationContent } | { readonly ok: false } {
  const known = new Map(fields.map((f) => [f.name, f]));
  const out: Record<string, ElicitationValue> = {};
  for (const [name, value] of Object.entries(content)) {
    const field = known.get(name);
    if (field === undefined) return { ok: false };
    if (field.kind === "text" && value === "" && !field.required) continue;
    if (!valueOk(field, value)) return { ok: false };
    out[name] = value;
  }
  for (const field of fields) {
    if (field.required && out[field.name] === undefined) return { ok: false };
  }
  return { ok: true, content: out };
}
