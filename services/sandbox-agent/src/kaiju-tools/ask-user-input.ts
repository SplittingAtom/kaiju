import {
  ASK_QUESTION_ID_RE,
  ASK_QUESTION_KINDS,
  ASK_USER_HINT_MAX,
  ASK_USER_OPTIONS_MAX,
  ASK_USER_OPTIONS_MIN,
  ASK_USER_OPTION_DESCRIPTION_MAX,
  ASK_USER_OPTION_LABEL_MAX,
  ASK_USER_OPTION_VALUE_MAX,
  ASK_USER_PLACEHOLDER_MAX,
  ASK_USER_PROMPT_MAX,
  ASK_USER_QUESTIONS_MAX,
  ASK_USER_REQUEST_MAX_BYTES,
  ASK_USER_TEXT_MAX,
  ASK_USER_TITLE_MAX,
  ASK_USER_YES_NO_LABEL_MAX,
} from "./protocol.js";

/**
 * Local check of an `ask_user` call (KOBE-1170, spec docs/specs/ask-user.md §4), mirroring
 * packages/protocol `askUserInputSchema` without its dependencies (the extension ships alone). It
 * exists for fast, model-readable errors; the server checks again and decides. Each problem names
 * the field, e.g. `questions[1].options: a multi question needs 2 to 8 options`.
 */

type Kind = (typeof ASK_QUESTION_KINDS)[number];

// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f]/u;
// eslint-disable-next-line no-control-regex
const CONTROLS_BUT_LINES = /[\u0000-\u0008\u000b-\u001f\u007f]/u;

const TOP_KEYS = new Set(["title", "questions"]);
const OPTION_KEYS = new Set(["value", "label", "description"]);
const COMMON_KEYS = ["id", "prompt", "hint", "kind", "required"];
const KIND_FIELDS: Readonly<Record<Kind, readonly string[]>> = {
  single: ["options", "allow_other"],
  multi: ["options", "allow_other", "min", "max"],
  yes_no: ["yes_label", "no_label"],
  text: ["multiline", "max_length", "placeholder"],
};
const KIND_SPECIFIC = new Set(Object.values(KIND_FIELDS).flat());

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A problem with one text field, or undefined; `lines` lets tabs and line breaks through. */
function textProblem(value: unknown, max: number, lines = false): string | undefined {
  if (typeof value !== "string") return "must be a string";
  if (value.length === 0) return "must not be empty";
  if (value.length > max) return `must be at most ${max} characters`;
  if ((lines ? CONTROLS_BUT_LINES : CONTROLS).test(value)) {
    return lines ? "must be plain text (no control characters)" : "must be one line of plain text";
  }
  return undefined;
}

function intProblem(value: unknown, min: number, max: number): string | undefined {
  if (typeof value !== "number" || !Number.isInteger(value)) return "must be a whole number";
  return value < min || value > max ? `must be between ${min} and ${max}` : undefined;
}

function optionsProblems(at: string, kind: Kind, options: unknown): string[] {
  const range = `${ASK_USER_OPTIONS_MIN} to ${ASK_USER_OPTIONS_MAX}`;
  if (!Array.isArray(options)) return [`${at}.options: a ${kind} question needs ${range} options`];
  if (options.length < ASK_USER_OPTIONS_MIN || options.length > ASK_USER_OPTIONS_MAX) {
    return [`${at}.options: a ${kind} question needs ${range} options, not ${options.length}`];
  }
  const problems: string[] = [];
  options.forEach((option: unknown, i) => {
    const o = `${at}.options[${i}]`;
    if (!isRecord(option)) {
      problems.push(`${o}: must be an object { value, label, description? }`);
      return;
    }
    for (const key of Object.keys(option)) {
      if (!OPTION_KEYS.has(key)) problems.push(`${o}.${key}: unknown field`);
    }
    const checks: [string, unknown, number][] = [
      ["value", option.value, ASK_USER_OPTION_VALUE_MAX],
      ["label", option.label, ASK_USER_OPTION_LABEL_MAX],
    ];
    if (option.description !== undefined) {
      checks.push(["description", option.description, ASK_USER_OPTION_DESCRIPTION_MAX]);
    }
    for (const [key, value, max] of checks) {
      const p = textProblem(value, max);
      if (p) problems.push(`${o}.${key}: ${p}`);
    }
  });
  const values = options.map((o: unknown) => (isRecord(o) ? o.value : undefined));
  if (new Set(values).size !== values.length) {
    problems.push(`${at}.options: option values must be unique`);
  }
  return problems;
}

function countProblems(at: string, q: Record<string, unknown>, choices: number): string[] {
  const problems: string[] = [];
  const most = ASK_USER_OPTIONS_MAX + 1;
  const min = q.min === undefined ? undefined : intProblem(q.min, 0, most);
  const max = q.max === undefined ? undefined : intProblem(q.max, 1, most);
  if (min) problems.push(`${at}.min: ${min}`);
  if (max) problems.push(`${at}.max: ${max}`);
  if (min || max) return problems;
  const top = typeof q.max === "number" ? q.max : choices;
  if (top > choices) problems.push(`${at}.max: above the number of choices (${choices})`);
  if (typeof q.min === "number" && q.min > top) problems.push(`${at}.min: above max (${top})`);
  return problems;
}

function kindProblems(at: string, kind: Kind, q: Record<string, unknown>): string[] {
  const problems: string[] = [];
  for (const field of ["allow_other", "multiline"]) {
    if (q[field] !== undefined && typeof q[field] !== "boolean") {
      problems.push(`${at}.${field}: must be true or false`);
    }
  }
  if (kind === "single" || kind === "multi") {
    const options = optionsProblems(at, kind, q.options);
    problems.push(...options);
    if (kind === "multi" && options.length === 0) {
      const count = (q.options as unknown[]).length + (q.allow_other === true ? 1 : 0);
      problems.push(...countProblems(at, q, count));
    }
  }
  for (const [field, max] of [
    ["yes_label", ASK_USER_YES_NO_LABEL_MAX],
    ["no_label", ASK_USER_YES_NO_LABEL_MAX],
    ["placeholder", ASK_USER_PLACEHOLDER_MAX],
  ] as const) {
    const p = q[field] === undefined ? undefined : textProblem(q[field], max);
    if (p) problems.push(`${at}.${field}: ${p}`);
  }
  if (q.max_length !== undefined) {
    const p = intProblem(q.max_length, 1, ASK_USER_TEXT_MAX);
    if (p) problems.push(`${at}.max_length: ${p}`);
  }
  return problems;
}

function questionProblems(at: string, q: unknown): string[] {
  if (!isRecord(q)) return [`${at}: must be an object { id, prompt, kind, ... }`];
  const problems: string[] = [];
  if (typeof q.id !== "string" || !ASK_QUESTION_ID_RE.test(q.id)) {
    problems.push(`${at}.id: must match ^[a-z][a-z0-9_]{0,31}$ (for example "region")`);
  }
  const prompt = textProblem(q.prompt, ASK_USER_PROMPT_MAX, true);
  if (prompt) problems.push(`${at}.prompt: ${prompt}`);
  const hint = q.hint === undefined ? undefined : textProblem(q.hint, ASK_USER_HINT_MAX);
  if (hint) problems.push(`${at}.hint: ${hint}`);
  if (q.required !== undefined && typeof q.required !== "boolean") {
    problems.push(`${at}.required: must be true or false`);
  }
  if (!ASK_QUESTION_KINDS.includes(q.kind as Kind)) {
    problems.push(`${at}.kind: must be one of ${ASK_QUESTION_KINDS.join(", ")}`);
    return problems;
  }
  const kind = q.kind as Kind;
  for (const key of Object.keys(q)) {
    if (KIND_SPECIFIC.has(key)) {
      if (!KIND_FIELDS[kind].includes(key)) {
        problems.push(`${at}.${key}: not allowed on a ${kind} question`);
      }
    } else if (!COMMON_KEYS.includes(key)) problems.push(`${at}.${key}: unknown field`);
  }
  return [...problems, ...kindProblems(at, kind, q)];
}

/** Every problem with an `ask_user` input; empty when it fits §4. */
export function askInputProblems(input: unknown): string[] {
  if (!isRecord(input)) return ["the input must be an object { title?, questions }"];
  const problems: string[] = [];
  for (const key of Object.keys(input)) {
    if (!TOP_KEYS.has(key)) problems.push(`${key}: unknown field`);
  }
  if (input.title !== undefined) {
    const p = textProblem(input.title, ASK_USER_TITLE_MAX);
    if (p) problems.push(`title: ${p}`);
  }
  const { questions } = input;
  if (
    !Array.isArray(questions) ||
    questions.length === 0 ||
    questions.length > ASK_USER_QUESTIONS_MAX
  ) {
    problems.push(`questions: give 1 to ${ASK_USER_QUESTIONS_MAX} questions in one call`);
    return problems;
  }
  questions.forEach((q: unknown, i) => problems.push(...questionProblems(`questions[${i}]`, q)));
  const ids = questions.map((q: unknown) => (isRecord(q) ? q.id : undefined));
  if (new Set(ids).size !== ids.length) problems.push("questions: question ids must be unique");
  if (Buffer.byteLength(JSON.stringify(input)) > ASK_USER_REQUEST_MAX_BYTES) {
    problems.push(`the call is larger than ${ASK_USER_REQUEST_MAX_BYTES / 1024} KiB`);
  }
  return problems;
}
