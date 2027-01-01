import { DELETE_SHARED_FILES_TOOL, type KaijuEventPayload } from "@kaiju/protocol";
import { visible } from "../security/visible";

type Requested = KaijuEventPayload<"approval.requested">;

/**
 * The approval card's style (KOBE-1116, decision AC-3): `destructive` only for the risky actions,
 * everything else `default`:
 * - a connector (MCP) tool the server classes destructive (its `destructiveHint`, or no hints);
 * - a Kaiju admin change that removes, revokes, disables or overrides something;
 * - a git force-push or branch delete (no git tool does either today: nothing is matched);
 * - a shell command the policy classes as dangerous (the policy has no per-command class today:
 *   `bash` is destructive by tool, so it keeps the default style);
 * - `delete_shared_files` (KOBE-1211): other people lose the files too.
 * Only the look changes: what may be remembered or approved together is the server's decision.
 */
export function approvalVariant(requested: Requested): "default" | "destructive" {
  if (requested.admin !== undefined) {
    return ADMIN_REMOVAL.test(requested.tool) ? "destructive" : "default";
  }
  if (requested.git !== undefined) return "default";
  if (requested.tool === DELETE_SHARED_FILES_TOOL) return "destructive";
  return requested.risk === "destructive" && requested.tool.startsWith(MCP_PREFIX)
    ? "destructive"
    : "default";
}

const MCP_PREFIX = "mcp__";

/** Kaiju admin tools that take something away (`team_members_remove`, `team_invites_revoke`…). */
const ADMIN_REMOVAL = /_(remove|revoke|disable|delete)$|override/;

/** Rows of the card's summary list: the input's top-level arguments, at most this many. */
export const SUMMARY_MAX_ROWS = 6;

/** Characters of one summary value; the exact input below always holds all of it. */
export const SUMMARY_MAX_CHARS = 120;

function oneLine(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function clip(text: string): string {
  return text.length > SUMMARY_MAX_CHARS ? `${text.slice(0, SUMMARY_MAX_CHARS)}…` : text;
}

/**
 * The key-value summary of the main arguments (AC-2), built from the very input the card shows in
 * full below it: every key and value through `visible()` (a key's newline too, so it stays one
 * line; a value's newline shows as a line break, KOBE-1151), long values cut. A summary only: the exact input is what runs, and it is always shown.
 */
export function summaryRows(input: unknown): { key: string; value: string }[] {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return [];
  const all = Object.entries(input as Record<string, unknown>);
  const rows = all.slice(0, SUMMARY_MAX_ROWS).map(([key, value]) => ({
    key: visible(key, /(?!)/),
    // A newline stays a line break (KOBE-1151); every other hidden character is escaped.
    value: clip(visible(oneLine(value))),
  }));
  const more = all.length - rows.length;
  return more > 0 ? [...rows, { key: "More", value: `${more} more in the input below` }] : rows;
}
