import { PROVENANCE_API_VERSION, canonicalZip } from "@kaiju/protocol";
import { pgCodeOf, sql, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { z } from "zod";
import { recordAudit } from "../../audit/record.js";
import { queueConnectorSkillSync } from "../skill-sync/run.js";
import type { BlobStore } from "../../retention/blobs.js";
import { blockedAmong } from "../../skills/blocklist.js";
import { validateZipBundle } from "../../skills/bundle.js";
import { ensureObject } from "../../skills/kaiju-seed.js";
import type { SkillLimits } from "../../skills/limits.js";
import { cautionKeys } from "../../skills/registry/review-findings.js";
import { compareSemver } from "../../skills/semver.js";
import { sha256Hex } from "../../skills/storage.js";
import {
  catalogSummary,
  connectorSkillSemver,
  kaijuNameBase,
  kaijuNameCandidates,
  runtimeSkillMd,
} from "./derive.js";
import { storedFile } from "./open.js";
import {
  approvedVersion,
  connectorRef,
  reviewablePin,
  reviewRow,
  skillRow,
  type ConnectorRef,
  type ReviewRow,
  type SkillRow,
} from "./store.js";

/**
 * Approve and Reject of a connector skill's manifest (KOBE-1018, MS-C; spec mcp-skills §5.4, §6
 * steps 4-5). Both name the reviewed `manifestHash`; a manifest that changed since (a refresh
 * moved the pin) is refused (`stale`), as for tools.
 *
 * Approve needs the review opened (files fetched and stored) and scanned: Pass approves, Caution
 * needs every finding acknowledged, Block needs a reason (the Site admin's override), and bytes on
 * the Site blocklist never pass. It derives the runtime bundle from the stored files (`SKILL.md`
 * named with the Kaiju name, its description prefixed with the origin), stores it, and in one
 * transaction makes the Catalog skill (first approval, publisher `connector`, bound to the
 * connector) and an immutable approved version, and moves the connector skill to `approved`.
 * Installing it where the connector is on is the connector sync's (KOBE-1019, MS-D), queued here.
 *
 * Reject records the hash: the same manifest is not offered again, a later change is; a changed
 * approved skill keeps serving its approved version (MS-3).
 */

export const approveSkillSchema = z.strictObject({
  manifestHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The Caution findings the admin acknowledged (`rule@file:line`). */
  acknowledged: z.array(z.string().min(1).max(800)).max(500).default([]),
  /** Required to approve a Block verdict: why the admin overrides the scan. */
  overrideReason: z.string().trim().min(1).max(1000).optional(),
});
export type ApproveSkillInput = z.infer<typeof approveSkillSchema>;

export const rejectSkillSchema = z.strictObject({
  manifestHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export type DecisionProblem =
  | "not_found"
  | "stale"
  | "not_reviewed"
  | "not_scanned"
  | "findings_unacknowledged"
  | "scan_override_reason"
  | "blocked"
  | "archived"
  | "invalid_package"
  | "name_unavailable"
  | "storage_unavailable";

export type DecisionResult<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly problem: DecisionProblem; readonly message?: string };

class Refused extends Error {
  constructor(
    readonly problem: DecisionProblem,
    readonly detail?: string,
  ) {
    super(problem);
  }
}

/** Runtime bundle limits: MS-7's (512 files, 16 MiB, SKILL.md 1 MiB) plus the origin prefix. */
export const CONNECTOR_BUNDLE_LIMITS: SkillLimits = {
  maxBundleBytes: 16 * 1024 * 1024 + 512 * 1024 + 64 * 1024,
  maxFiles: 512,
  maxUncompressedBytes: 16 * 1024 * 1024 + 64 * 1024,
  maxFileBytes: 16 * 1024 * 1024,
  maxSkillMdBytes: 1024 * 1024 + 64 * 1024,
  // The zip is Kaiju's own canonical zip of verified files: no bomb to guard against.
  maxRatio: 100_000,
  ratioFloorBytes: 1024 * 1024,
  maxPathBytes: 240,
};

/** The scan's problem with approving, if any (Pass / Caution / Block / Not scanned yet). */
export function scanProblem(
  review: Pick<ReviewRow, "scan" | "verdict">,
  input: Pick<ApproveSkillInput, "acknowledged" | "overrideReason">,
): DecisionProblem | null {
  if (review.scan === null || review.verdict === null) return "not_scanned";
  if (review.verdict === "block") return input.overrideReason ? null : "scan_override_reason";
  const acked = new Set(input.acknowledged);
  return cautionKeys(review.scan).every((k) => acked.has(k)) ? null : "findings_unacknowledged";
}

/** The Catalog skill's name: the one it has, else the first free `<connector>-<skill>`. */
async function chooseName(db: KaijuDb, connector: ConnectorRef, row: SkillRow): Promise<string> {
  const approved = await approvedVersion(db, row.approvedVersionId);
  if (approved) return approved.kaijuName;
  for (const name of kaijuNameCandidates(kaijuNameBase(connector.name, row.name))) {
    const { rows } = await db.execute(sql`SELECT 1 FROM registry_skills WHERE name = ${name}`);
    if (rows.length === 0) return name;
  }
  throw new Refused("name_unavailable");
}

interface Built {
  readonly runtimeZip: Uint8Array;
  readonly runtimeHash: string;
  readonly runtimeKey: string;
  readonly manifest: Record<string, unknown>;
}

/** The runtime bundle from the stored files (§5.4), stored by its hash. */
async function buildRuntime(
  blobs: BlobStore,
  review: ReviewRow,
  kaijuName: string,
  connectorName: string,
): Promise<Built> {
  const files = new Map<string, Uint8Array>();
  for (const f of review.files) {
    const bytes = await storedFile(blobs, f);
    if (bytes === null) throw new Refused("storage_unavailable");
    if (f.path === "SKILL.md") {
      const derived = runtimeSkillMd(bytes, kaijuName, connectorName);
      if (!derived) throw new Refused("invalid_package", "SKILL.md has no usable frontmatter.");
      files.set(f.path, derived);
    } else files.set(f.path, bytes);
  }
  const valid = validateZipBundle(canonicalZip(files), CONNECTOR_BUNDLE_LIMITS);
  if (!valid.ok) throw new Refused("invalid_package", valid.error.message);
  const runtimeHash = sha256Hex(valid.value.zip);
  const runtimeKey = await ensureObject(blobs, valid.value.zip, runtimeHash);
  return {
    runtimeZip: valid.value.zip,
    runtimeHash,
    runtimeKey,
    manifest: (valid.value.manifest ?? {}) as Record<string, unknown>,
  };
}

interface ApprovedOut {
  readonly skillId: string;
  readonly versionId: string;
  readonly kaijuName: string;
  readonly semver: string;
  readonly first: boolean;
}

/** The checks Approve repeats under the skill's row lock. */
async function lockedChecks(
  tx: KaijuTx,
  connectorId: string,
  skillId: string,
  input: ApproveSkillInput,
) {
  const row = await skillRow(tx, connectorId, skillId, true);
  if (!row) throw new Refused("not_found");
  const pin = reviewablePin(row);
  if (!pin || pin.manifestHash !== input.manifestHash) throw new Refused("stale");
  const review = await reviewRow(tx, row.id, pin.manifestHash);
  if (!review) throw new Refused("not_reviewed");
  const problem = scanProblem(review, input);
  if (problem) throw new Refused(problem);
  return { row, pin, review };
}

async function catalogSkill(
  tx: KaijuTx,
  row: SkillRow,
  connector: ConnectorRef,
  kaijuName: string,
  description: unknown,
): Promise<{ id: string; first: boolean; last: string | null }> {
  const approved = await approvedVersion(tx, row.approvedVersionId);
  if (approved) {
    const { rows } = await tx.execute<{ status: string; semver: string | null }>(sql`
      SELECT s.status::text AS status,
             (SELECT v.semver FROM registry_versions v WHERE v.skill_id = s.id
               ORDER BY v.seq DESC LIMIT 1) AS semver
        FROM registry_skills s WHERE s.id = ${approved.skillId} FOR UPDATE`);
    if (rows[0]?.status === "archived") throw new Refused("archived");
    return { id: approved.skillId, first: false, last: rows[0]?.semver ?? null };
  }
  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO registry_skills (name, publisher, summary, connector_id)
    VALUES (${kaijuName}, 'connector', ${catalogSummary(connector.name, description)},
      ${connector.id})
    RETURNING id`);
  const id = inserted.rows[0]?.id;
  if (!id) throw new Error("connector catalog skill insert returned no row");
  return { id, first: true, last: null };
}

function provenance(
  connector: ConnectorRef,
  row: SkillRow,
  review: ReviewRow,
  out: { kaijuName: string; semver: string; runtimeHash: string },
  userId: string,
  at: Date,
  overrideReason: string | undefined,
) {
  return {
    apiVersion: PROVENANCE_API_VERSION,
    publisher: "connector",
    name: out.kaijuName,
    version: out.semver,
    hashes: { runtime: out.runtimeHash, package: review.packageHash },
    publishedBy: { userId, at: at.toISOString() },
    connector: { id: connector.id, name: connector.name, uri: row.uri, skillName: row.name },
    manifestHash: review.manifestHash,
    scan: {
      scanner: {
        name: "kaiju-skill-scanner",
        version: review.scan?.rulesVersion ?? null,
        rulesVersion: review.scan?.rulesVersion ?? null,
      },
      verdict: review.verdict,
      // A Block approved by the Site admin's override, with the reason they gave.
      ...(review.verdict === "block" && overrideReason
        ? { override: { reason: overrideReason } }
        : {}),
    },
    createdAt: at.toISOString(),
  };
}

async function approveInTx(
  tx: KaijuTx,
  connector: ConnectorRef,
  skillId: string,
  userId: string,
  input: ApproveSkillInput,
  built: Built & { readonly kaijuName: string },
): Promise<ApprovedOut> {
  const { row, pin, review } = await lockedChecks(tx, connector.id, skillId, input);
  if ((await blockedAmong(tx, [built.runtimeHash, review.packageHash])).length > 0)
    throw new Refused("blocked");
  const skill = await catalogSkill(
    tx,
    row,
    connector,
    built.kaijuName,
    pin.frontmatter.description,
  );
  const semver = connectorSkillSemver(pin.frontmatter, skill.last);
  if (skill.last !== null && compareSemver(semver, skill.last) <= 0) throw new Refused("stale");
  const now = new Date();
  const prov = provenance(
    connector,
    row,
    review,
    { ...built, semver },
    userId,
    now,
    input.overrideReason,
  );
  const source = { connector_id: connector.id, uri: row.uri, manifest_hash: pin.manifestHash };
  const inserted = await tx.execute<{ id: string }>(sql`
    INSERT INTO registry_versions (skill_id, publisher, semver, seq, runtime_hash, package_hash,
      runtime_storage_key, runtime_size_bytes, package_storage_key, manifest, provenance, source,
      scan, verdict, state, submitted_by, submitted_at, approved_at)
    VALUES (${skill.id}, 'connector', ${semver},
      (SELECT coalesce(max(seq), 0) + 1 FROM registry_versions WHERE skill_id = ${skill.id}),
      ${built.runtimeHash}, ${review.packageHash}, ${built.runtimeKey}, ${built.runtimeZip.length},
      ${review.packageStorageKey}, ${JSON.stringify(built.manifest)}::jsonb,
      ${JSON.stringify(prov)}::jsonb, ${JSON.stringify(source)}::jsonb,
      ${JSON.stringify(review.scan)}::jsonb, ${review.verdict}::scan_verdict, 'approved',
      ${userId}, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)
    RETURNING id`);
  const versionId = inserted.rows[0]?.id;
  if (!versionId) throw new Error("connector skill version insert returned no row");
  await tx.execute(sql`
    UPDATE connector_skills
       SET state = 'approved', name = ${pin.name}, frontmatter = ${JSON.stringify(pin.frontmatter)}::jsonb,
           manifest = ${JSON.stringify(pin.manifest)}::jsonb, manifest_hash = ${pin.manifestHash},
           proposed = NULL, declined_reason = NULL, approved_version_id = ${versionId},
           pinned_by = ${userId}, updated_at = now()
     WHERE id = ${row.id}`);
  await recordAudit(tx, {
    action: "mcp.connector.skill_approved",
    target: {
      connectorId: connector.id,
      name: connector.name,
      skillUri: row.uri,
      skillName: pin.name,
      manifestHash: pin.manifestHash,
      skillId: skill.id,
      registryVersionId: versionId,
      kaijuName: built.kaijuName,
      semver,
      verdict: review.verdict ?? "pass",
      ...(review.verdict === "block" ? { scanOverride: true as const } : {}),
      acknowledgedFindings: review.scan ? cautionKeys(review.scan).length : 0,
      first: skill.first,
    },
  });
  // MS-2 (KOBE-1019): the skill follows its connector into every Workspace that has it on; a
  // re-approval reaches them through Track latest, and the job also keeps the version in step.
  await queueConnectorSkillSync(tx, connector.id, "approved");
  return { skillId: skill.id, versionId, kaijuName: built.kaijuName, semver, first: skill.first };
}

const refusedOf = <T>(err: unknown): DecisionResult<T> => {
  if (err instanceof Refused)
    return {
      ok: false,
      problem: err.problem,
      ...(err.detail === undefined ? {} : { message: err.detail }),
    };
  // Another approval took the name or the number meanwhile.
  if (pgCodeOf(err) === "23505") return { ok: false, problem: "stale" };
  throw err;
};

export async function approveConnectorSkill(
  deps: { readonly db: KaijuDb; readonly blobs: BlobStore | undefined },
  connectorId: string,
  skillId: string,
  userId: string,
  input: ApproveSkillInput,
): Promise<DecisionResult<{ approved: ApprovedOut }>> {
  try {
    const connector = await connectorRef(deps.db, connectorId);
    const row = connector ? await skillRow(deps.db, connectorId, skillId) : undefined;
    if (!connector || !row) return { ok: false, problem: "not_found" };
    const pin = reviewablePin(row);
    if (!pin || pin.manifestHash !== input.manifestHash) return { ok: false, problem: "stale" };
    const review = await reviewRow(deps.db, row.id, pin.manifestHash);
    if (!review) return { ok: false, problem: "not_reviewed" };
    const problem = scanProblem(review, input);
    if (problem) return { ok: false, problem };
    if (!deps.blobs) return { ok: false, problem: "storage_unavailable" };
    const kaijuName = await chooseName(deps.db, connector, row);
    // Bytes before records, as for every catalog version.
    const built = await buildRuntime(deps.blobs, review, kaijuName, connector.name);
    const approved = await deps.db.transaction((tx) =>
      approveInTx(tx, connector, skillId, userId, input, { ...built, kaijuName }),
    );
    return { ok: true, approved };
  } catch (err) {
    return refusedOf(err);
  }
}

export async function rejectConnectorSkill(
  db: KaijuDb,
  connectorId: string,
  skillId: string,
  manifestHash: string,
): Promise<DecisionResult<{ approvedKept: boolean }>> {
  try {
    const connector = await connectorRef(db, connectorId);
    if (!connector) return { ok: false, problem: "not_found" };
    return await db.transaction(async (tx) => {
      const row = await skillRow(tx, connectorId, skillId, true);
      if (!row) throw new Refused("not_found");
      const pin = reviewablePin(row);
      if (!pin || pin.manifestHash !== manifestHash) throw new Refused("stale");
      const approvedKept = row.approvedVersionId !== null;
      // A new skill keeps the rejected pin; a changed approved one keeps its approved pin.
      await tx.execute(sql`
        UPDATE connector_skills
           SET state = 'rejected', proposed = NULL, rejected_hash = ${manifestHash}, updated_at = now()
         WHERE id = ${row.id}`);
      await recordAudit(tx, {
        action: "mcp.connector.skill_rejected",
        target: {
          connectorId,
          name: connector.name,
          skillUri: row.uri,
          skillName: pin.name,
          manifestHash,
          approvedKept,
        },
      });
      return { ok: true as const, approvedKept };
    });
  } catch (err) {
    return refusedOf(err);
  }
}
