import { sql, type KaijuTx } from "@kaiju/db";
import type { SemanticMemoryStatus } from "@kaiju/protocol";
import type { ItemRow } from "../items/item-row.js";
import { locate } from "../items/location.js";
import { toItem } from "../items/run-memory.js";
import type { SelectLane } from "../items/select.js";
import type { InactiveRow } from "./verdicts.js";

/**
 * The Memory Workbench preview's own reads (KOBE-956), besides the run path's: all in the
 * caller's `withTeam()` transaction, every team table filtered by `team_id` explicitly as well.
 * Personal (`user`) and portable rows of anyone but the viewer are only ever counted here
 * ({@link readHiddenCounts}): no statement, id or date of theirs is selected.
 */

/** Archived or superseded items read per layer, best keyword match first. */
export const INACTIVE_READ_MAX = 16;

export interface SourceRun {
  readonly threadId: string;
  readonly message: string;
  readonly projectId: string | null;
}

/**
 * A message run of a conversation the viewer owns (MW-9: only their own messages), with the
 * message it sent; undefined for anything else (another person's thread, a deleted thread,
 * compaction or notebook runs, an unknown id).
 */
export async function readSourceRun(
  tx: KaijuTx,
  teamId: string,
  viewerId: string,
  runId: string,
): Promise<SourceRun | undefined> {
  const res = await tx.execute<{ thread_id: string; input: string; project_id: string | null }>(sql`
    SELECT r.thread_id, r.input, t.project_id
      FROM runs r
      JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${teamId} AND t.team_id = ${teamId} AND r.id = ${runId}
       AND r.kind = 'message' AND t.owner_user_id = ${viewerId} AND t.deleted_at IS NULL`);
  const row = res.rows[0];
  return row
    ? { threadId: row.thread_id, message: row.input, projectId: row.project_id }
    : undefined;
}

/** The project's name, when it is in this Workspace (access is checked separately). */
export async function readProjectName(
  tx: KaijuTx,
  teamId: string,
  projectId: string,
): Promise<string | null | undefined> {
  const res = await tx.execute<{ name: string | null }>(sql`
    SELECT p.name FROM projects p WHERE p.team_id = ${teamId} AND p.id = ${projectId}`);
  return res.rows[0] === undefined ? undefined : res.rows[0].name;
}

export async function isWorkspaceMember(
  tx: KaijuTx,
  teamId: string,
  userId: string,
): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM team_members m
                    WHERE m.team_id = ${teamId} AND m.user_id = ${userId}) AS ok`);
  return res.rows[0]?.ok === true;
}

export interface HiddenCounts {
  readonly personalMemories: number;
  readonly portableMemories: number;
  readonly personalNotes: number;
}

/**
 * How many personal memories, portable memories and personal notes (`MEMORY.md` files) the
 * shared view leaves out (MW-7): of one member, or of every member of the Workspace. Counts
 * only; nothing of the rows themselves is read.
 */
export async function readHiddenCounts(
  tx: KaijuTx,
  teamId: string,
  memberId: string | null,
): Promise<HiddenCounts> {
  const whose = (column: string) =>
    memberId === null
      ? sql`${sql.raw(column)} IN (SELECT m.user_id FROM team_members m WHERE m.team_id = ${teamId})`
      : sql`${sql.raw(column)} = ${memberId}`;
  const res = await tx.execute<{ personal: string; portable: string; notes: string }>(sql`
    SELECT
      (SELECT count(*) FROM semantic_memory_items i
        WHERE i.team_id = ${teamId} AND i.scope = 'user' AND i.status = 'active'
          AND ${whose("i.owner_user_id")}) AS personal,
      (SELECT count(*) FROM portable_memory_items p
        WHERE p.status = 'active' AND ${whose("p.owner_user_id")}) AS portable,
      (SELECT count(*) FROM memory_docs d
        WHERE d.team_id = ${teamId} AND d.scope = 'user' AND d.path = 'MEMORY.md'
          AND d.deleted_at IS NULL AND ${whose("d.owner_user_id")}) AS notes`);
  const row = res.rows[0];
  return {
    personalMemories: Number(row?.personal ?? 0),
    portableMemories: Number(row?.portable ?? 0),
    personalNotes: Number(row?.notes ?? 0),
  };
}

interface InactiveItemRow extends ItemRow {
  readonly status: Exclude<SemanticMemoryStatus, "active">;
}

/**
 * Archived and superseded items of the readable layers that a word of the query matches (a memory
 * people expected may have been archived), best {@link INACTIVE_READ_MAX} per layer. `userId`
 * is whose personal and portable rows are read: the caller passes only lanes it may show.
 */
export async function readInactiveMatches(
  tx: KaijuTx,
  who: { readonly teamId: string; readonly userId: string },
  layers: readonly (SelectLane | "policy")[],
  words: readonly string[],
): Promise<InactiveRow[]> {
  if (words.length === 0 || layers.length === 0) return [];
  const parts = layers.map((layer) => {
    const loc = locate(layer === "policy" ? "site" : layer, who.teamId, who.userId);
    const policy = layer === "policy" ? loc.policy : sql`NOT ${loc.policy}`;
    return sql`SELECT * FROM (
      SELECT ${layer}::text AS lane, i.id, i.kind, i.pinned, i.status,
             i.current_version AS version, v.statement, v.actor_kind,
             to_char(${loc.asOf}, 'YYYY-MM-DD') AS as_of,
             to_char(v.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS saved_on
        FROM ${loc.items} i
        JOIN ${loc.versions} v ON ${loc.versionOf} AND v.version = i.current_version
        CROSS JOIN p
       WHERE ${loc.where} AND i.status IN ('archived', 'superseded') AND ${policy}
         AND v.statement_tsv @@ p.q
       ORDER BY ts_rank(v.statement_tsv, p.q) DESC, i.id
       LIMIT ${INACTIVE_READ_MAX}) AS ${sql.raw(`x_${layer}`)}`;
  });
  const res = await tx.execute<InactiveItemRow>(sql`
    WITH p AS (SELECT to_tsquery('english', NULLIF(${words.join(" | ")}, '')) AS q)
    ${sql.join(parts, sql` UNION ALL `)}`);
  return res.rows.map((r) => ({
    item: r.lane === "policy" ? toItem("site", true, r) : toItem(r.lane, false, r),
    layer: r.lane,
    status: r.status,
  }));
}

/**
 * Which query words each statement matches, by the same full-text rules as the lane read
 * (`to_tsvector('english', statement) @@ to_tsquery('english', word)`). Reads no table.
 */
export async function readMatchedWords(
  tx: KaijuTx,
  items: readonly { readonly id: string; readonly statement: string }[],
  words: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (items.length === 0 || words.length === 0) return out;
  const res = await tx.execute<{ ord: string; words: string[] }>(sql`
    SELECT s.ord::text AS ord, array_agg(w.word ORDER BY w.n) AS words
      FROM unnest(${sql.param(items.map((i) => i.statement))}::text[]) WITH ORDINALITY AS s(t, ord)
     CROSS JOIN unnest(${sql.param([...words])}::text[]) WITH ORDINALITY AS w(word, n)
     WHERE to_tsvector('english', s.t) @@ to_tsquery('english', w.word)
     GROUP BY s.ord`);
  for (const row of res.rows) {
    const item = items[Number(row.ord) - 1];
    if (item) out.set(item.id, row.words);
  }
  return out;
}
