import {
  AGENT_DRAFT_FIELDS,
  type AgentDraftField,
  type SettingChange,
  type WideningSetting,
} from "@kaiju/agent-file";
import { sql, type AgentDraftHeldKind, type KaijuTx } from "@kaiju/db";
import { keyColumns, keyValues, ofDraft, tablesOf, type DraftKey } from "./keys.js";
import { notifyAgentDraftChanged, putBlob, readBlob, sweepBlobs } from "./revisions.js";

/**
 * Held changes of an agent draft (KOBE-1030, Agent builder 5.2, 5.5, choice 3), one per field and
 * kind: `queued`, a member's edit made while an agent turn holds the draft (a later edit of the
 * same field replaces it), applied after the turn as one member revision per author; `widening`,
 * an agent's change that widens tools, connectors, approval mode or memory, waiting for a member's
 * Confirm (a newer proposal for the same setting replaces the older). Prompt texts live in the
 * draft's blobs. Runs inside the caller's transaction holding the agent's row lock.
 */

export interface HeldChange {
  readonly field: AgentDraftField;
  readonly kind: AgentDraftHeldKind;
  /** The new value (undefined: the key is removed; memory null: as the current version). */
  readonly value: unknown;
  readonly authorUserId: string;
  readonly authorName: string | null;
  readonly runId: string | null;
  /** Widening only: what the change adds and removes (`classifyAgentChange`'s answer). */
  readonly classification: SettingChange | null;
  readonly createdAt: Date;
}

type RawHeld = {
  field: string;
  kind: AgentDraftHeldKind;
  value: unknown;
  value_sha256: string | null;
  author_user_id: string;
  author_name: string | null;
  run_id: string | null;
  classification: SettingChange | null;
  created_at: Date | string;
};

const fieldOrder = (f: string) => AGENT_DRAFT_FIELDS.indexOf(f as AgentDraftField);

/** The held changes, oldest first (by field order within the same moment). */
export async function listHeld(
  tx: KaijuTx,
  key: DraftKey,
  kind?: AgentDraftHeldKind,
): Promise<HeldChange[]> {
  const { held } = tablesOf(key);
  const res = await tx.execute<RawHeld>(sql`
    SELECT h.field, h.kind, h.value, h.value_sha256, h.author_user_id, u.name AS author_name,
           h.run_id, h.classification, h.created_at
      FROM ${held} h LEFT JOIN users u ON u.id = h.author_user_id
     WHERE ${ofDraft(key, "h")} ${kind ? sql`AND h.kind = ${kind}` : sql``}
     ORDER BY h.created_at, h.field`);
  const out: HeldChange[] = [];
  for (const r of res.rows.sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime() ||
      fieldOrder(a.field) - fieldOrder(b.field),
  )) {
    const field = r.field as AgentDraftField;
    let value: unknown = r.value ?? (field === "memory" ? null : undefined);
    if (field === "prompt") value = r.value_sha256 ? await readBlob(tx, key, r.value_sha256) : "";
    out.push({
      field,
      kind: r.kind,
      value,
      authorUserId: r.author_user_id,
      authorName: r.author_name,
      runId: r.run_id,
      classification: r.classification,
      createdAt: new Date(r.created_at),
    });
  }
  return out;
}

/** How many held changes of each kind the draft has. */
export async function heldCounts(
  tx: KaijuTx,
  key: DraftKey,
): Promise<{ queued: number; widening: number }> {
  const { held } = tablesOf(key);
  const res = await tx.execute<{ kind: AgentDraftHeldKind; n: number }>(
    sql`SELECT kind, count(*)::int AS n FROM ${held} WHERE ${ofDraft(key)} GROUP BY kind`,
  );
  const n = (k: AgentDraftHeldKind) => res.rows.find((r) => r.kind === k)?.n ?? 0;
  return { queued: n("queued"), widening: n("widening") };
}

interface HoldInput {
  readonly field: AgentDraftField;
  readonly kind: AgentDraftHeldKind;
  readonly value: unknown;
  readonly authorUserId: string;
  readonly runId?: string | null;
  readonly classification?: SettingChange | null;
}

/** Holds one change, replacing the field's held change of the same kind. */
export async function holdChange(tx: KaijuTx, key: DraftKey, h: HoldInput): Promise<void> {
  const { held } = tablesOf(key);
  const prompt =
    h.field === "prompt"
      ? await putBlob(tx, key, typeof h.value === "string" ? h.value : "")
      : null;
  const value =
    h.field === "prompt" || h.value === undefined || h.value === null
      ? null
      : JSON.stringify(h.value);
  const classification = h.classification ? JSON.stringify(h.classification) : null;
  await tx.execute(sql`
    INSERT INTO ${held} (${keyColumns(key)}, field, kind, value, value_sha256, author_user_id,
                         run_id, classification)
    VALUES (${keyValues(key)}, ${h.field}, ${h.kind}, ${value}::jsonb, ${prompt},
            ${h.authorUserId}, ${h.runId ?? null}, ${classification}::jsonb)
    ON CONFLICT (${keyColumns(key)}, field, kind) DO UPDATE
       SET value = EXCLUDED.value, value_sha256 = EXCLUDED.value_sha256,
           author_user_id = EXCLUDED.author_user_id, run_id = EXCLUDED.run_id,
           classification = EXCLUDED.classification, created_at = now()`);
  await sweepBlobs(tx, key);
  await notifyAgentDraftChanged(tx, key.agentId);
}

/** Removes held changes (one field and kind, all of a kind, or all); how many went. */
export async function dropHeld(
  tx: KaijuTx,
  key: DraftKey,
  which: { readonly kind?: AgentDraftHeldKind; readonly field?: AgentDraftField } = {},
): Promise<number> {
  const { held } = tablesOf(key);
  const res = await tx.execute(sql`
    DELETE FROM ${held} WHERE ${ofDraft(key)}
      ${which.kind ? sql`AND kind = ${which.kind}` : sql``}
      ${which.field ? sql`AND field = ${which.field}` : sql``}`);
  if ((res.rowCount ?? 0) > 0) {
    await sweepBlobs(tx, key);
    await notifyAgentDraftChanged(tx, key.agentId);
  }
  return res.rowCount ?? 0;
}

/** The pending widening of one setting, or null. */
export async function pendingWidening(
  tx: KaijuTx,
  key: DraftKey,
  setting: WideningSetting,
): Promise<HeldChange | null> {
  return (await listHeld(tx, key, "widening")).find((h) => h.field === setting) ?? null;
}
