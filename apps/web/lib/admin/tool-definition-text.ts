import type { ToolDefinition } from "./api/site/connectors";

/** Who may see the tool (KOBE-435): Pi ("the model"), apps, both or neither. */
export function visibilityText(v: readonly string[] | undefined): string {
  if (v === undefined) return "the model and apps (default)";
  const parts = [v.includes("model") ? "the model" : null, v.includes("app") ? "apps" : null];
  const shown = parts.filter((p) => p !== null);
  return shown.length === 0 ? "nobody" : `${shown.join(" and ")} only`;
}

/** Pretty JSON with object keys sorted recursively, so key order alone never differs (KOBE-1042). */
export function sortedJson(value: unknown): string {
  return JSON.stringify(sortKeys(value), null, 2) ?? "null";
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}

/**
 * A tool definition as readable text in a fixed order (KOBE-1042, VD-1): description, risk hints
 * (annotations except the title), visible to, sent as headers, app template, then the input schema
 * as pretty JSON with sorted keys. Diffing two of these shows the whole change.
 */
export function toolDefinitionText(def: ToolDefinition): string {
  const hints = Object.entries(def.annotations ?? {})
    .filter(([k]) => k !== "title")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : (JSON.stringify(sortKeys(v)) ?? "")}`);
  const headers = [...(def.headers ?? [])].map((h) => `${h.argument} → ${h.header}`);
  return [
    `Description: ${def.description === "" ? "(no description)" : def.description}`,
    `Risk hints: ${hints.length === 0 ? "none" : hints.join(", ")}`,
    `Visible to: ${visibilityText(def.ui?.visibility)}`,
    `Sent as headers: ${headers.length === 0 ? "none" : headers.join(", ")}`,
    `App template: ${def.ui?.resourceUri === undefined ? "none" : def.ui.resourceUri}`,
    "Input schema:",
    sortedJson(def.inputSchema),
  ].join("\n");
}
