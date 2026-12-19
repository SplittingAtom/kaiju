import { canonicalZip } from "@kaiju/protocol";
import type { ScanResult } from "@kaiju/skill-scanner";
import { sql, type Envelope, type KaijuDb } from "@kaiju/db";
import { recordAuditAfter } from "../../audit/record.js";
import type { BlobStore } from "../../retention/blobs.js";
import { readVerified } from "../../skills/blob-read.js";
import { catalogObjectKey, ensureObject, scanDocument } from "../../skills/kaiju-seed.js";
import { scanCanonicalZip } from "../../skills/review.js";
import { ScanBusyError, scanIncomplete } from "../../skills/scan-pool.js";
import { sha256Hex } from "../../skills/storage.js";
import type { RefreshSupport } from "../grants.js";
import { chooseProbeCredential, probeSecret, type ProbeCredential } from "../probe-credential.js";
import type { ConnectorProbe } from "../probe.js";
import { verifyFetched, type FetchProblem } from "./files.js";
import {
  connectorRef,
  reviewablePin,
  reviewRow,
  skillRow,
  type ReviewRow,
  type SkillRow,
} from "./store.js";

/**
 * Opening a connector skill's review (KOBE-1018, MS-C; spec mcp-skills §5.6, §6 step 2, MS-4):
 * the first open of a manifest fetches every file once through mcp-proxy with the connector's
 * admin credential (MS-8: the site key, else the acting admin's own, else the pinning admin's),
 * verifies them (files.ts), stores each file's bytes in the catalog object store by its SHA-256
 * and the canonical package zip by its hash, scans the package in the shared scan pool and
 * records the review. Opening it again never fetches again: a review whose scan did not finish
 * (busy, timed out) is scanned again from the stored package. Nothing is fetched on listing,
 * refresh or approval; runs never fetch.
 */

export interface OpenDeps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore | undefined;
  readonly prober: ConnectorProbe;
  readonly envelope: Envelope | undefined;
  readonly oauthRefresh?: RefreshSupport | undefined;
}

export type OpenFailure =
  | { readonly error: "not_found" | "not_reviewable" | "storage_unavailable" }
  | { readonly error: "fetch_failed"; readonly failure: string }
  | { readonly error: FetchProblem; readonly message: string };

export type OpenResult =
  | { readonly ok: true; readonly review: ReviewRow; readonly fetched: boolean }
  | ({ readonly ok: false } & OpenFailure);

const fail = (f: OpenFailure): OpenResult => ({ ok: false, ...f });

/** The acting admin's credential, else the pinning admin's (KOBE-431's rule, as Re-probe). */
async function credentialFor(deps: OpenDeps, connectorId: string, adminId: string) {
  const own = await chooseProbeCredential(
    deps.db,
    deps.envelope,
    connectorId,
    adminId,
    deps.oauthRefresh,
  );
  if (own.source !== "none") return own;
  return chooseProbeCredential(deps.db, deps.envelope, connectorId, "pinned_by", deps.oauthRefresh);
}

/** The scan, or null when it did not finish (busy or incomplete): "Not scanned yet". */
async function scanOrNull(zip: Uint8Array, owner: string): Promise<ScanResult | null> {
  try {
    const scan = await scanCanonicalZip(zip, { owner });
    return scanIncomplete(scan) ? null : scan;
  } catch (err) {
    if (err instanceof ScanBusyError) return null;
    throw err;
  }
}

async function fetchFiles(
  deps: OpenDeps,
  connector: { readonly id: string; readonly url: string },
  adminId: string,
  pin: NonNullable<ReturnType<typeof reviewablePin>>,
) {
  const read = deps.prober.readSkillFiles;
  if (read === undefined) return fail({ error: "fetch_failed", failure: "proxy_unavailable" });
  const credential: ProbeCredential = await credentialFor(deps, connector.id, adminId);
  const secret = probeSecret(credential);
  const answer = await read.call(
    deps.prober,
    connector.url,
    secret?.value,
    connector.id,
    secret?.kind ?? "api_key",
    pin.uri,
    pin.manifest.map((f) => f.uri),
  );
  if (!answer.ok) return fail({ error: "fetch_failed", failure: answer.failure });
  const verified = verifyFetched(pin, answer.skill, answer.files);
  if (!verified.ok) return fail({ error: verified.problem, message: verified.message });
  return verified;
}

/** Opens (fetching once) or returns the review of the skill's reviewable manifest. */
export async function openSkillReview(
  deps: OpenDeps,
  connectorId: string,
  skillId: string,
  adminId: string,
): Promise<OpenResult> {
  const connector = await connectorRef(deps.db, connectorId);
  const row = connector ? await skillRow(deps.db, connectorId, skillId) : undefined;
  if (!connector || !row) return fail({ error: "not_found" });
  const pin = reviewablePin(row);
  if (!pin) return fail({ error: "not_reviewable" });
  if (!deps.blobs) return fail({ error: "storage_unavailable" });
  const blobs = deps.blobs;
  const existing = await reviewRow(deps.db, row.id, pin.manifestHash);
  if (existing) {
    if (existing.scan !== null) return { ok: true, review: existing, fetched: false };
    return rescan(deps.db, blobs, existing, adminId);
  }
  const verified = await fetchFiles(deps, connector, adminId, pin);
  if (!("files" in verified)) return verified;
  // Bytes before records (content-addressed, shared, never overwritten): each file by its
  // SHA-256, for the file view and the diff of a later version; the package by its hash.
  for (const f of verified.files) await ensureObject(blobs, f.bytes, f.sha256);
  const zip = canonicalZip(new Map(verified.files.map((f) => [f.path, f.bytes])));
  const packageHash = sha256Hex(zip);
  const packageKey = await ensureObject(blobs, zip, packageHash);
  const scan = await scanOrNull(zip, adminId);
  const files = verified.files.map(({ bytes: _bytes, ...f }) => f);
  await deps.db.execute(sql`
    INSERT INTO connector_skill_reviews (connector_skill_id, manifest_hash, files, package_hash,
      package_storage_key, package_size_bytes, scan, verdict, fetched_by, scanned_at)
    VALUES (${row.id}, ${pin.manifestHash}, ${JSON.stringify(files)}::jsonb, ${packageHash},
      ${packageKey}, ${zip.length}, ${scan ? JSON.stringify(scanDocument(scan)) : null}::jsonb,
      ${scan?.verdict ?? null}::scan_verdict, ${adminId}, ${scan ? sql`now()` : null})
    ON CONFLICT (connector_skill_id, manifest_hash) DO NOTHING`);
  await recordAuditAfter(deps.db, {
    action: "mcp.connector.skill_fetched",
    target: {
      connectorId,
      name: connector.name,
      skillUri: row.uri,
      skillName: pin.name,
      manifestHash: pin.manifestHash,
      files: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
      verdict: scan?.verdict ?? "unscanned",
    },
  });
  const stored = await reviewRow(deps.db, row.id, pin.manifestHash);
  if (!stored) throw new Error("connector skill review insert returned no row");
  return { ok: true, review: stored, fetched: true };
}

/** Scans a stored review again (its first scan did not finish); never fetches. */
async function rescan(
  db: KaijuDb,
  blobs: BlobStore,
  review: ReviewRow,
  adminId: string,
): Promise<OpenResult> {
  const zip = await readVerified(
    blobs,
    review.packageStorageKey,
    review.packageHash,
    review.packageSizeBytes,
  ).catch(() => null);
  if (zip === null) return fail({ error: "storage_unavailable" });
  const scan = await scanOrNull(zip, adminId);
  if (scan === null) return { ok: true, review, fetched: false };
  await db.execute(sql`
    UPDATE connector_skill_reviews
       SET scan = ${JSON.stringify(scanDocument(scan))}::jsonb, verdict = ${scan.verdict}::scan_verdict,
           scanned_at = now()
     WHERE id = ${review.id} AND scan IS NULL`);
  return {
    ok: true,
    review: { ...review, scan: scanDocument(scan), verdict: scan.verdict },
    fetched: false,
  };
}

/** A stored file's bytes, verified against its SHA-256 (the review's file view and diff). */
export async function storedFile(
  blobs: BlobStore,
  file: { readonly sha256: string; readonly size: number },
): Promise<Uint8Array | null> {
  return readVerified(
    blobs,
    catalogObjectKey(blobs.prefix, file.sha256),
    file.sha256,
    file.size,
  ).catch(() => null);
}

export type { SkillRow };
