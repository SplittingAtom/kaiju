import { sql, type KaijuTx } from "@kaiju/db";
import { uuidArray } from "../retention/purge.js";
import type { ResourceCount } from "./gather.js";
import { topicTerms } from "./topics.js";

/**
 * Writing a refresh's results (KOBE-894, spec §3 and SSD5), in one `withTeam()` transaction, so a
 * refresh replaces the Workspace's generated rows all at once or not at all.
 *
 * Starters: a new starter that matches an existing generated row (same wording, or the same topic
 * in other words: most content terms shared) **updates** that row: its count and `generated_at`
 * move on, and an admin's hide (`hidden_at`) or pin stays; a pinned row also keeps its wording
 * (the admin pinned that text). Other new starters are inserted. Existing generated rows the
 * refresh did not produce are deleted, except hidden ones (so the job never shows them again
 * while it keeps producing the topic) and pinned ones; the retention pass removes those once
 * they have not been produced for 30 days. An admin's own starters are never touched.
 *
 * Resources: replaced outright (they carry no curation).
 */

export interface NewStarter {
  readonly label: string;
  readonly prompt: string;
  readonly memberCount: number;
}

export interface StoreCounts {
  readonly inserted: number;
  readonly updated: number;
  readonly deleted: number;
  /** New starters matching a hidden row: kept hidden. */
  readonly hidden: number;
}

type ExistingRow = {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
  readonly pinned: boolean;
  readonly hidden: boolean;
};

/** Share of the smaller term set two starters must share to be the same topic. */
const SAME_TOPIC = 0.6;

function sameTopic(a: NewStarter, b: ExistingRow): boolean {
  if (a.label.toLowerCase() === b.label.toLowerCase()) return true;
  const x = new Set(topicTerms(`${a.label} ${a.prompt}`));
  const y = topicTerms(`${b.label} ${b.prompt}`);
  if (x.size === 0 || y.length === 0) return false;
  const shared = y.filter((t) => x.has(t)).length;
  return shared >= 2 && shared / Math.min(x.size, y.length) >= SAME_TOPIC;
}

export async function replaceGeneratedStarters(
  tx: KaijuTx,
  teamId: string,
  starters: readonly NewStarter[],
): Promise<StoreCounts> {
  const res = await tx.execute<ExistingRow>(sql`
    SELECT id, label, prompt, pinned, hidden_at IS NOT NULL AS hidden
      FROM smart_starters
     WHERE team_id = ${teamId} AND origin = 'generated'
     ORDER BY created_at, id
       FOR UPDATE`);
  const existing = res.rows;
  const matched = new Set<string>();
  let inserted = 0;
  let updated = 0;
  let hidden = 0;
  for (const s of starters) {
    const row = existing.find((e) => !matched.has(e.id) && sameTopic(s, e));
    if (row) {
      matched.add(row.id);
      if (row.hidden) hidden += 1;
      // A pinned row keeps the wording the admin pinned; a hidden one stays hidden.
      await tx.execute(sql`
        UPDATE smart_starters
           SET member_count = ${s.memberCount}, generated_at = now(), updated_at = now(),
               label = CASE WHEN pinned THEN label ELSE ${s.label} END,
               prompt = CASE WHEN pinned THEN prompt ELSE ${s.prompt} END
         WHERE team_id = ${teamId} AND id = ${row.id}`);
      updated += 1;
      continue;
    }
    await tx.execute(sql`
      INSERT INTO smart_starters (team_id, origin, label, prompt, member_count, generated_at)
      VALUES (${teamId}, 'generated', ${s.label}, ${s.prompt}, ${s.memberCount}, now())`);
    inserted += 1;
  }
  const stale = existing.filter((e) => !matched.has(e.id) && !e.hidden && !e.pinned);
  let deleted = 0;
  if (stale.length > 0) {
    const ids = stale.map((e) => e.id);
    const del = await tx.execute(sql`
      DELETE FROM smart_starters
       WHERE team_id = ${teamId} AND origin = 'generated' AND id = ANY(${uuidArray(ids)})`);
    deleted = del.rowCount ?? 0;
  }
  return { inserted, updated, deleted, hidden };
}

export async function replaceResources(
  tx: KaijuTx,
  teamId: string,
  rows: readonly ResourceCount[],
): Promise<number> {
  await tx.execute(sql`DELETE FROM smart_starter_resources WHERE team_id = ${teamId}`);
  for (const r of rows) {
    await tx.execute(sql`
      INSERT INTO smart_starter_resources
        (team_id, kind, project_id, path, connector_id, item, use_count, member_count,
         last_used_at, computed_at)
      VALUES (${teamId}, ${r.kind}, ${r.projectId}, ${r.path}, ${r.connectorId}, ${r.item},
              ${r.useCount}, ${r.memberCount}, ${r.lastUsedAt.toISOString()}, now())`);
  }
  return rows.length;
}
