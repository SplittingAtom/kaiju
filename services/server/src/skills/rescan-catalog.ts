import { SYSTEM_ACTOR, sql } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import { SCAN_DID_NOT_FINISH, scanStored } from "./rescan-cache.js";
import { decide, startClock } from "./rescan-incomplete.js";
import { scanDocument } from "./kaiju-seed.js";
import type { RowContext, Tally } from "./rescan-rows.js";
import { BATCH } from "./rescan-rows.js";

/**
 * Rescans of connector skills' Catalog versions (KOBE-1020, Skills over MCP §5.6): a Site admin
 * approved the package the connector served, scanned under the rule set of that day; a rule-set
 * change scans the stored package again, like a team version's. A version a rescan newly turns
 * Block is suspended (`suspended_at`: runs leave it out until a Site admin decides again); a
 * version that was already Block (approved with the admin's override) stays as it is. A rescan
 * that keeps not finishing suspends it after the same period as for team versions, and a finished
 * one that doesn't block lifts exactly that suspension. Registry versions have no rescan columns,
 * so the rule set, the unfinished-rescan clock and the suspension's reason live in the stored
 * scan document (`ruleSet`, `rescanIncompleteSince`, `rescanIncompleteRuleSet`,
 * `suspendedReason`). Site-wide records: no team is involved and nobody is emailed by row; the
 * Site console's rescan run lists each suspension.
 */

const REASON = "rescan_incomplete";

type Row = {
  readonly id: string;
  readonly skillId: string;
  readonly slug: string;
  readonly seq: number;
  readonly runtime_hash: string;
  readonly runtime_storage_key: string | null;
  readonly runtime_size_bytes: number | null;
  readonly package_hash: string;
  readonly package_storage_key: string | null;
};

const staleScan = (ruleSet: number) => sql`coalesce((v.scan ->> 'ruleSet')::int, 0) < ${ruleSet}`;

/** Approved connector versions: the ones a rescan covers. */
const COVERED = sql`v.publisher = 'connector' AND v.state = 'approved'`;

export async function anyStaleCatalog(ctx: RowContext): Promise<boolean> {
  const res = await ctx.db.execute(
    sql`SELECT 1 FROM registry_versions v WHERE ${COVERED} AND ${staleScan(ctx.ruleSet)} LIMIT 1`,
  );
  return res.rows.length > 0;
}

/** One batch, ordered by version id; the last id, or undefined when none were left. */
export async function catalogBatch(
  ctx: RowContext,
  tally: Tally,
  after: string | undefined,
): Promise<string | undefined> {
  const res = await ctx.db.execute<Row>(sql`
    SELECT v.id, v.skill_id AS "skillId", s.name AS slug, v.seq, v.runtime_hash,
           v.runtime_storage_key, v.runtime_size_bytes, v.package_hash, v.package_storage_key
      FROM registry_versions v JOIN registry_skills s ON s.id = v.skill_id
     WHERE ${COVERED} AND ${staleScan(ctx.ruleSet)} ${after ? sql`AND v.id > ${after}::uuid` : sql``}
     ORDER BY v.id LIMIT ${BATCH}`);
  for (const row of res.rows) {
    if (!row.runtime_storage_key) {
      tally.failed += 1;
      continue;
    }
    const scan = await scanStored(
      ctx,
      {
        storageKey: row.runtime_storage_key,
        packageStorageKey: row.package_storage_key,
        contentHash: row.runtime_hash,
        packageHash: row.package_hash,
        sizeBytes: row.runtime_size_bytes ?? 0,
      },
      ctx.cache,
      { catalogVersionId: row.id, scope: "catalog" },
    );
    if (scan === SCAN_DID_NOT_FINISH) {
      tally.unfinished += 1;
      await noteUnfinished(ctx, row, tally);
      continue;
    }
    if (!scan) {
      tally.failed += 1;
      continue;
    }
    await apply(ctx, row, scan, tally);
  }
  return res.rows.length === 0 ? undefined : res.rows[res.rows.length - 1]?.id;
}

interface Locked {
  readonly scan: Record<string, unknown>;
  readonly verdict: string;
  readonly suspended: boolean;
}

async function lock(tx: Parameters<Parameters<RowContext["db"]["transaction"]>[0]>[0], id: string) {
  const res = await tx.execute<{
    scan: Record<string, unknown>;
    verdict: string;
    suspended: boolean;
  }>(
    sql`SELECT scan, verdict::text AS verdict, suspended_at IS NOT NULL AS suspended
          FROM registry_versions WHERE id = ${id} FOR UPDATE`,
  );
  const cur = res.rows[0];
  return cur ? ({ ...cur } satisfies Locked) : undefined;
}

const ruleSetOf = (scan: Record<string, unknown>) =>
  typeof scan.ruleSet === "number" ? scan.ruleSet : null;

async function apply(
  ctx: RowContext,
  row: Row,
  result: Parameters<typeof scanDocument>[0],
  tally: Tally,
): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const cur = await lock(tx, row.id);
    const seen = cur ? ruleSetOf(cur.scan) : null;
    if (!cur || (seen !== null && seen >= ctx.ruleSet)) return;
    const before = cur.verdict;
    const suspend = !cur.suspended && result.verdict === "block" && before !== "block";
    // Only a suspension made for an unfinished rescan is lifted by a finished one.
    const lift = !suspend && cur.suspended && cur.scan.suspendedReason === REASON;
    const {
      rescanIncompleteSince: _since,
      rescanIncompleteRuleSet: _set,
      suspendedReason: _reason,
      ...kept
    } = cur.scan;
    const next = {
      ...kept,
      ...scanDocument(result),
      ruleSet: ctx.ruleSet,
      ...(cur.suspended && !lift && cur.scan.suspendedReason !== undefined
        ? { suspendedReason: cur.scan.suspendedReason }
        : {}),
    };
    await tx.execute(sql`
      UPDATE registry_versions
         SET scan = ${JSON.stringify(next)}::jsonb, verdict = ${result.verdict}::scan_verdict,
             suspended_at = ${suspend ? sql`now()` : lift ? sql`NULL` : sql`suspended_at`},
             updated_at = now()
       WHERE id = ${row.id}`);
    tally.scanned += 1;
    if (before !== result.verdict) tally.changed += 1;
    if (!suspend) return;
    await suspendAudit(tx, ctx, row, false);
    tally.suspended.push({
      scope: "catalog",
      skillId: row.skillId,
      version: row.id,
      slug: row.slug,
    });
  });
}

async function suspendAudit(
  tx: Parameters<Parameters<RowContext["db"]["transaction"]>[0]>[0],
  ctx: RowContext,
  row: Row,
  incomplete: boolean,
): Promise<void> {
  await recordAudit(tx, {
    action: "skill.rescan.suspended",
    actor: SYSTEM_ACTOR,
    target: {
      skillId: row.skillId,
      slug: row.slug,
      version: row.seq,
      scope: "catalog",
      registryVersionId: row.id,
      ruleSetVersion: ctx.ruleSetVersion,
      ...(incomplete ? { reason: REASON } : {}),
    },
  });
}

/** A rescan that didn't finish: start the clock, or suspend once the period is over. */
async function noteUnfinished(ctx: RowContext, row: Row, tally: Tally): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const cur = await lock(tx, row.id);
    if (!cur) return;
    const since = cur.scan.rescanIncompleteSince;
    const step = decide(ctx, {
      ruleSet: ruleSetOf(cur.scan),
      rescanIncompleteSince: typeof since === "string" ? new Date(since) : null,
      rescanIncompleteRuleSet:
        typeof cur.scan.rescanIncompleteRuleSet === "number"
          ? cur.scan.rescanIncompleteRuleSet
          : null,
    });
    if (step === "start") {
      const clock = startClock(ctx);
      const doc = {
        ...cur.scan,
        rescanIncompleteSince: clock.rescanIncompleteSince.toISOString(),
        rescanIncompleteRuleSet: clock.rescanIncompleteRuleSet,
      };
      await tx.execute(
        sql`UPDATE registry_versions SET scan = ${JSON.stringify(doc)}::jsonb WHERE id = ${row.id}`,
      );
      return;
    }
    if (step !== "suspend" || cur.suspended) return;
    const doc = { ...cur.scan, suspendedReason: REASON };
    await tx.execute(sql`
      UPDATE registry_versions SET scan = ${JSON.stringify(doc)}::jsonb, suspended_at = now(),
             updated_at = now() WHERE id = ${row.id}`);
    await suspendAudit(tx, ctx, row, true);
    tally.suspended.push({
      scope: "catalog",
      skillId: row.skillId,
      version: row.id,
      slug: row.slug,
    });
  });
}
