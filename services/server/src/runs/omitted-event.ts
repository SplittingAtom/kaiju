import { CONTEXT_OMITTED_MAX_ITEMS, type ContextOmission } from "@kaiju/protocol";
import { sql, type KaijuTx } from "@kaiju/db";
import type { Omission } from "../resolver/resolve.js";

/** Longest `context.omitted` item name (the protocol bound). */
export const OMISSION_NAME_MAX = 256;

/**
 * The `context.omitted` items for a run's omissions: names clamped to the protocol bound (with an
 * ellipsis), empty names dropped, at most the protocol's item count. Undefined when nothing is
 * left, so the caller skips the event: a payload the schema rejects would roll back the start.
 */
export function omittedItems(omissions: readonly Omission[]): Omission[] | undefined {
  const items = omissions
    .filter((o) => o.name.trim() !== "")
    .map((o) =>
      o.name.length > OMISSION_NAME_MAX
        ? { ...o, name: `${o.name.slice(0, OMISSION_NAME_MAX - 1)}…` }
        : o,
    )
    .slice(0, CONTEXT_OMITTED_MAX_ITEMS);
  return items.length > 0 ? items : undefined;
}

const itemKey = (o: { readonly kind: string; readonly name: string }) => `${o.kind}\u0000${o.name}`;

/**
 * KOBE-1044 (OM-1, OM-2): marks `repeated: true` on each item the conversation's previous started
 * run left out for the same reason, so the chat shows an item once per conversation: on the first
 * run that leaves it out, and again only when it is newly left out (also after a run that kept
 * it) or its reason changed. Comparing with the previous run alone is enough: every started run
 * records its full list, so an item that run did not leave out counts as new again.
 */
export function markRepeated(
  items: readonly Omission[],
  previous: readonly Omission[],
): ContextOmission[] {
  const before = new Map(previous.map((o) => [itemKey(o), o.reason]));
  return items.map((o) => ({
    kind: o.kind,
    name: o.name,
    reason: o.reason,
    ...(before.get(itemKey(o)) === o.reason ? { repeated: true as const } : {}),
  }));
}

/**
 * What the thread's previous started message run (before `runId`) left out, from its
 * `context.omitted` event (compaction, branch summary and notebook runs never resolve tools, so
 * they are skipped); empty when it left nothing out, or when there is no such run (a new conversation; a fork
 * or copy is a new thread, so a new conversation too). Inside the caller's `withTeam()`.
 */
export async function previousOmissionsInTx(
  tx: KaijuTx,
  teamId: string,
  threadId: string,
  runId: string,
): Promise<Omission[]> {
  const res = await tx.execute<{ payload: { items?: unknown } | null }>(sql`
    SELECT e.payload FROM (
      SELECT id FROM runs
       WHERE team_id = ${teamId} AND thread_id = ${threadId} AND id <> ${runId}
         AND kind = 'message' AND started_at IS NOT NULL
       ORDER BY started_at DESC, created_at DESC
       LIMIT 1) prev
    LEFT JOIN run_events e
      ON e.team_id = ${teamId} AND e.run_id = prev.id AND e.type = 'context.omitted'
     ORDER BY e.seq LIMIT 1`);
  const items = res.rows[0]?.payload?.items;
  return Array.isArray(items) ? items.filter(isOmission) : [];
}

function isOmission(v: unknown): v is Omission {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.kind === "string" && typeof o.name === "string" && typeof o.reason === "string";
}
