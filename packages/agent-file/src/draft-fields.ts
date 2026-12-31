import type { AgentMemorySetting } from "@kaiju/protocol";
import { WIDENING_SETTINGS, type WideningSetting } from "./classify.js";
import type { AgentFrontmatter } from "./schema.js";

/**
 * The agent draft by field (Agent builder 5.2): what a held change replaces, what a revision's
 * summary names, and what a member's save changed. Each frontmatter key is a field, except `tools`,
 * whose `allow` and `deny` lists are fields of their own (they widen differently, 5.5); the system
 * prompt and the draft's memory setting are fields too.
 */
export const AGENT_DRAFT_FIELDS = [
  "name",
  "role",
  "description",
  "icon",
  "model",
  "skills",
  "connectors",
  "tools.allow",
  "tools.deny",
  "approval_mode",
  "codemode",
  "starters",
  "prompt",
  "memory",
] as const;
export type AgentDraftField = (typeof AGENT_DRAFT_FIELDS)[number];

/** The agent-level state a revision snapshots (scenarios join in AGB-3). */
export interface AgentDraftState {
  readonly frontmatter: AgentFrontmatter;
  readonly prompt: string;
  /** The draft's memory setting; null: the current version's (5.1). */
  readonly memory: AgentMemorySetting | null;
}

export const isWideningField = (field: AgentDraftField): field is WideningSetting =>
  (WIDENING_SETTINGS as readonly string[]).includes(field);

/** A field's value (undefined: the key is absent; null memory: as the current version). */
export function draftField(state: AgentDraftState, field: AgentDraftField): unknown {
  switch (field) {
    case "prompt":
      return state.prompt;
    case "memory":
      return state.memory;
    case "tools.allow":
      return state.frontmatter.tools?.allow;
    case "tools.deny":
      return state.frontmatter.tools?.deny;
    default:
      return state.frontmatter[field];
  }
}

/**
 * The state with one field replaced (a new object; `undefined` removes the key). The result is
 * not validated: callers run `validateAgentDefinition` on it before saving.
 */
export function withDraftField(
  state: AgentDraftState,
  field: AgentDraftField,
  value: unknown,
): AgentDraftState {
  if (field === "prompt") return { ...state, prompt: typeof value === "string" ? value : "" };
  if (field === "memory") return { ...state, memory: (value ?? null) as AgentMemorySetting | null };
  if (field === "tools.allow" || field === "tools.deny") {
    const key = field === "tools.allow" ? "allow" : "deny";
    const { [key]: _old, ...rest } = state.frontmatter.tools ?? {};
    const tools = value === undefined ? rest : { ...rest, [key]: value };
    const { tools: _tools, ...frontmatter } = state.frontmatter;
    return {
      ...state,
      frontmatter: (Object.keys(tools).length > 0
        ? { ...frontmatter, tools }
        : frontmatter) as AgentFrontmatter,
    };
  }
  const { [field]: _old, ...frontmatter } = state.frontmatter;
  return {
    ...state,
    frontmatter: (value === undefined
      ? frontmatter
      : { ...frontmatter, [field]: value }) as AgentFrontmatter,
  };
}

/** Canonical JSON of a value for comparison (object keys sorted; undefined stays undefined). */
function canonical(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
}

export const sameFieldValue = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

/** The fields whose values differ between two states, in field order. */
export function changedDraftFields(a: AgentDraftState, b: AgentDraftState): AgentDraftField[] {
  return AGENT_DRAFT_FIELDS.filter((f) => !sameFieldValue(draftField(a, f), draftField(b, f)));
}

const FIELD_LABELS: Readonly<Record<AgentDraftField, string>> = {
  name: "Name",
  role: "Role",
  description: "Description",
  icon: "Icon",
  model: "Model",
  skills: "Skills",
  connectors: "Connectors",
  "tools.allow": "Allowed tools",
  "tools.deny": "Denied tools",
  approval_mode: "Approval mode",
  codemode: "Codemode",
  starters: "Starters",
  prompt: "Instructions",
  memory: "Memory",
};

/** The builder's name for a field ("Instructions" for the prompt). */
export const draftFieldLabel = (field: AgentDraftField): string => FIELD_LABELS[field];
