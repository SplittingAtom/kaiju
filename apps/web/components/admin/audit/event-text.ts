import type { AuditLogEvent } from "../../../lib/admin/api/audit-log";

const HOUR_MS = 3_600_000;

/**
 * Whether an event's IP address and user agent may still be shown: only before the site's
 * erasure period has passed (KOBE-17). The server erases them; this keeps the page from showing a
 * value in the gap before the sweep runs. `hours` null (unknown) shows none.
 */
export function clientDetailsVisible(at: string, hours: number | null, now: number): boolean {
  if (hours === null) return false;
  const time = new Date(at).getTime();
  return Number.isFinite(time) && now - time < hours * HOUR_MS;
}

export function actorLabel(e: AuditLogEvent): string {
  if (e.actor.kind === "system") return "Kaiju (system)";
  if (e.actor.kind === "agent") return `Agent ${e.actor.id ?? ""}`.trim();
  return e.actor.name ?? e.actor.id ?? "Unknown";
}

/** A target value as text: strings as they are, anything else as JSON. Never markup. */
export function plainValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  return JSON.stringify(value) ?? String(value);
}

/** The one-line target summary of a row: `key=value` pairs, cut to `max` characters. */
export function targetSummary(target: Record<string, unknown>, max = 160): string {
  const text = Object.entries(target)
    .map(([key, value]) => `${key}=${plainValue(value)}`)
    .join(" ");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** The first segment of an action: its category (`identity.member.removed` → `identity`). */
export const categoryOf = (action: string) => action.split(".", 1)[0] ?? action;
