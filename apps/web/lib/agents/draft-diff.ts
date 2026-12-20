import { lineDiff, type DiffRow } from "../files/line-diff";
import type { AgentDraftState } from "./draft-api";

/**
 * What one agent draft revision changed, per field (KOBE-1031, spec 5.2): text fields as line
 * rows (kept, removed, added), lists as the entries added and removed. The History section shows
 * it with "added" / "removed" in words, not colour alone.
 */
export type FieldDiff =
  | {
      readonly field: string;
      readonly label: string;
      readonly kind: "text";
      readonly rows: readonly DiffRow[];
    }
  | {
      readonly field: string;
      readonly label: string;
      readonly kind: "list";
      readonly added: readonly string[];
      readonly removed: readonly string[];
    };

/** The builder's names for the draft's fields (as `@kaiju/agent-file`'s `draftFieldLabel`). */
const LABELS: Readonly<Record<string, string>> = {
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
  starters: "Starters",
  prompt: "Instructions",
  memory: "Memory",
};

const LIST_FIELDS = new Set(["skills", "connectors", "tools.allow", "tools.deny", "starters"]);

export const fieldLabel = (field: string): string => LABELS[field] ?? field;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

function listOf(state: AgentDraftState | null, field: string): string[] {
  if (!state) return [];
  const fm = state.frontmatter;
  if (field === "tools.allow" || field === "tools.deny") {
    const tools = fm["tools"];
    const key = field === "tools.allow" ? "allow" : "deny";
    return typeof tools === "object" && tools !== null
      ? strings((tools as Record<string, unknown>)[key])
      : [];
  }
  const value = fm[field];
  if (field === "connectors" && value === "all") return ["every connector"];
  if (field === "skills" && typeof value === "object" && value !== null && !Array.isArray(value)) {
    return strings((value as { exclusive?: unknown }).exclusive);
  }
  return strings(value);
}

function textOf(state: AgentDraftState | null, field: string): string {
  if (!state) return "";
  if (field === "prompt") return state.prompt;
  if (field === "memory") return state.memory ?? "";
  const value = state.frontmatter[field];
  return typeof value === "string" ? value : "";
}

/** Each of `fields` from `before` (null: none kept) to `after`. */
export function draftDiff(
  before: AgentDraftState | null,
  after: AgentDraftState,
  fields: readonly string[],
): FieldDiff[] {
  return fields.map((field) => {
    const label = fieldLabel(field);
    if (LIST_FIELDS.has(field)) {
      const was = listOf(before, field);
      const now = listOf(after, field);
      return {
        field,
        label,
        kind: "list",
        added: now.filter((x) => !was.includes(x)),
        removed: was.filter((x) => !now.includes(x)),
      };
    }
    return {
      field,
      label,
      kind: "text",
      rows: lineDiff(textOf(before, field), textOf(after, field)),
    };
  });
}
