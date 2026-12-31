import {
  AGENT_APPROVAL_MODES,
  ALL_CONNECTORS,
  agentWarnings,
  validateAgentDefinition,
  type AgentApprovalMode,
  type AgentDefinition,
} from "@kaiju/agent-file";

/** The builder's form state: plain strings (one entry per line for lists), never the wire shape. */
export interface FormState {
  readonly name: string;
  readonly role: string;
  readonly description: string;
  readonly icon: string;
  readonly model: string;
  /** `dangerous` (AC1) is offered to site and team admins only; the server enforces it. */
  readonly approvalMode: "" | AgentApprovalMode;
  /** The agent may write scripts that call its tools (KOBE-1076); off unless turned on. */
  readonly codemode: boolean;
  readonly skills: string;
  readonly skillsExclusive: boolean;
  readonly connectors: string;
  /** `connectors: all` (KOBE-254): every connector the team enables; the list is then unused. */
  readonly connectorsAll: boolean;
  readonly toolsAllow: string;
  readonly toolsDeny: string;
  readonly starters: string;
}

export const EMPTY_FORM: FormState = {
  name: "",
  role: "",
  description: "",
  icon: "",
  model: "",
  approvalMode: "",
  codemode: false,
  skills: "",
  skillsExclusive: false,
  connectors: "",
  connectorsAll: false,
  toolsAllow: "",
  toolsDeny: "",
  starters: "",
};

export type FieldKey = keyof FormState | "prompt" | "slug" | "form";
export type FieldErrors = Readonly<Partial<Record<FieldKey, readonly string[]>>>;

/**
 * The shared editor's sections (KOBE-1031, spec AB-11), in order. The form's fields live in the
 * first three; Test and History hold no field.
 */
export const EDITOR_SECTIONS = [
  "overview",
  "instructions",
  "capabilities",
  "test",
  "history",
] as const;
export type EditorSection = (typeof EDITOR_SECTIONS)[number];

/** Which section holds each field; `form` (whole-definition errors) shows under the form. */
const SECTION_OF: Readonly<Record<Exclude<FieldKey, "form">, EditorSection>> = {
  slug: "overview",
  name: "overview",
  icon: "overview",
  role: "overview",
  description: "overview",
  prompt: "instructions",
  starters: "instructions",
  model: "capabilities",
  approvalMode: "capabilities",
  codemode: "capabilities",
  skills: "capabilities",
  skillsExclusive: "capabilities",
  connectors: "capabilities",
  connectorsAll: "capabilities",
  toolsAllow: "capabilities",
  toolsDeny: "capabilities",
};

/** The first section (in editor order) with a field error, or null when none has one. */
export function firstSectionWithError(errors: FieldErrors): EditorSection | null {
  const holding = new Set(
    (Object.keys(errors) as FieldKey[])
      .filter((k): k is Exclude<FieldKey, "form"> => k !== "form" && (errors[k]?.length ?? 0) > 0)
      .map((k) => SECTION_OF[k]),
  );
  return EDITOR_SECTIONS.find((s) => holding.has(s)) ?? null;
}

export type Validation =
  | { readonly ok: true; readonly definition: AgentDefinition; readonly warnings: string[] }
  | { readonly ok: false; readonly errors: FieldErrors };

/** One entry per non-blank line, trimmed. */
export const splitLines = (text: string): string[] =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

const joinLines = (list: unknown): string =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === "string").join("\n") : "";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

/**
 * Connector names typed in the list that `connectors: all` replaces on save (KOBE-254): shown to
 * the builder and warned about, never dropped silently.
 */
export function replacedConnectorNames(form: FormState): string[] {
  return form.connectorsAll ? splitLines(form.connectors) : [];
}

/** The frontmatter object the API takes; empty fields are left out (schema: optional, not blank). */
export function toFrontmatter(form: FormState): Record<string, unknown> {
  const out: Record<string, unknown> = { name: form.name };
  const put = (key: string, value: string) => {
    if (value.trim() !== "") out[key] = value;
  };
  put("role", form.role);
  put("description", form.description);
  put("icon", form.icon);
  put("model", form.model);
  const skills = splitLines(form.skills);
  if (form.skillsExclusive) out.skills = { exclusive: skills };
  else if (skills.length > 0) out.skills = skills;
  const connectors = splitLines(form.connectors);
  if (form.connectorsAll) out.connectors = ALL_CONNECTORS;
  else if (connectors.length > 0) out.connectors = connectors;
  const allow = splitLines(form.toolsAllow);
  const deny = splitLines(form.toolsDeny);
  if (allow.length > 0 || deny.length > 0) {
    out.tools = {
      ...(allow.length > 0 ? { allow } : {}),
      ...(deny.length > 0 ? { deny } : {}),
    };
  }
  if (form.approvalMode !== "") out.approval_mode = form.approvalMode;
  if (form.codemode) out.codemode = true;
  const starters = splitLines(form.starters);
  if (starters.length > 0) out.starters = starters;
  return out;
}

/** Form state for a stored frontmatter (the server only stores validated documents). */
export function fromFrontmatter(frontmatter: Record<string, unknown>): FormState {
  const skills = frontmatter.skills;
  const exclusive =
    typeof skills === "object" && skills !== null && !Array.isArray(skills)
      ? (skills as { exclusive?: unknown }).exclusive
      : undefined;
  const tools = (frontmatter.tools ?? {}) as { allow?: unknown; deny?: unknown };
  const mode = frontmatter.approval_mode;
  return {
    name: str(frontmatter.name),
    role: str(frontmatter.role),
    description: str(frontmatter.description),
    icon: str(frontmatter.icon),
    model: str(frontmatter.model),
    approvalMode: AGENT_APPROVAL_MODES.find((m) => m === mode) ?? "",
    codemode: frontmatter.codemode === true,
    skills: joinLines(exclusive ?? skills),
    skillsExclusive: exclusive !== undefined,
    connectors: joinLines(frontmatter.connectors),
    connectorsAll: frontmatter.connectors === ALL_CONNECTORS,
    toolsAllow: joinLines(tools.allow),
    toolsDeny: joinLines(tools.deny),
    starters: joinLines(frontmatter.starters),
  };
}

const PATH_FIELDS: Readonly<Record<string, FieldKey>> = {
  name: "name",
  role: "role",
  description: "description",
  icon: "icon",
  model: "model",
  skills: "skills",
  connectors: "connectors",
  approval_mode: "approvalMode",
  codemode: "codemode",
  starters: "starters",
  "tools.allow": "toolsAllow",
  "tools.deny": "toolsDeny",
};

/** Maps an agent-file issue path (`frontmatter.skills.exclusive.1`) to a form field and entry. */
function fieldOf(path: string): { field: FieldKey; entry: number | null } {
  if (path === "prompt") return { field: "prompt", entry: null };
  const parts = path.split(".");
  if (parts[0] !== "frontmatter") return { field: "form", entry: null };
  const rest = parts.slice(1).filter((p) => p !== "exclusive");
  const last = rest.at(-1);
  const index = last !== undefined && /^\d+$/.test(last) ? Number(last) : null;
  const key = (index === null ? rest : rest.slice(0, -1)).join(".");
  return { field: PATH_FIELDS[key] ?? "form", entry: index };
}

/** Validates with the same schema the server applies (`@kaiju/agent-file`), per form field. */
export function validateForm(form: FormState, prompt: string): Validation {
  const result = validateAgentDefinition({ frontmatter: toFrontmatter(form), prompt });
  if (result.ok) {
    const replaced = replacedConnectorNames(form);
    return {
      ok: true,
      definition: result.definition,
      warnings: [
        ...agentWarnings(result.definition.frontmatter).map((w) => w.message),
        ...(replaced.length > 0
          ? [
              `every team connector replaces the ${replaced.length} connector names listed (${replaced.join(", ")}); they are not saved`,
            ]
          : []),
      ],
    };
  }
  const errors: Partial<Record<FieldKey, string[]>> = {};
  for (const issue of result.issues) {
    const { field, entry } = fieldOf(issue.path);
    const message = entry === null ? issue.message : `Entry ${entry + 1} ${issue.message}`;
    errors[field] = [...(errors[field] ?? []), message];
  }
  return { ok: false, errors };
}
