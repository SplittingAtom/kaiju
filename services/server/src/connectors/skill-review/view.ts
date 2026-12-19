import {
  parseProposedConnectorSkill,
  type ConnectorSkillDeclineReason,
  type ConnectorSkillReviewFile,
  type ConnectorSkillState,
  type KaijuDb,
} from "@kaiju/db";
import type { BlobStore } from "../../retention/blobs.js";
import { cautionKeys, findingKey } from "../../skills/registry/review-findings.js";
import { displayName, kaijuNameBase } from "./derive.js";
import { storedFile } from "./open.js";
import {
  approvedHash,
  approvedVersion,
  connectorRef,
  reviewablePin,
  reviewRow,
  skillRow,
  skillRows,
  type ReviewRow,
  type SkillRow,
} from "./store.js";

/**
 * What the Site console shows of a connector's skills (KOBE-1018, MS-C §9): the Skills section's
 * rows with their states, and one skill's review (file list, frontmatter with the fields Kaiju
 * ignores, scan verdict and findings, the approved version's files for the diff). File content
 * comes from {@link reviewFileContent}, as JSON text only.
 */

/**
 * The frontmatter fields Kaiju uses or keeps as plain information; every other field (tool
 * grants, hooks, models, permissions: spec §3 rule 4, §8) is shown "ignored in Kaiju". A skill
 * never grants anything (no server code reads such fields, `no-preapproval.test.ts`).
 */
export const USED_FRONTMATTER: readonly string[] = [
  "name",
  "description",
  "metadata",
  "license",
  "compatibility",
];

export interface SkillListItem {
  readonly id: string;
  readonly uri: string;
  readonly name: string;
  /** "Connector · skill" (MS-6). */
  readonly displayName: string;
  readonly state: ConnectorSkillState;
  readonly description: string | null;
  /** The approved Catalog version, while the skill has one (it serves, MS-3). */
  readonly approved: {
    readonly versionId: string;
    readonly skillId: string;
    readonly kaijuName: string;
    readonly semver: string;
  } | null;
  /** The manifest waiting for review (a new skill, or a change of an approved one). */
  readonly waiting: {
    readonly manifestHash: string;
    readonly files: number;
    readonly bytes: number;
  } | null;
  /** Why Kaiju declines it (or its change): dynamic, too large, malformed. */
  readonly declinedReason: ConnectorSkillDeclineReason | null;
  readonly listedAt: string;
}

const descriptionOf = (fm: Record<string, unknown>) =>
  typeof fm.description === "string" ? fm.description.slice(0, 1024) : null;

async function listItem(db: KaijuDb, connectorName: string, row: SkillRow): Promise<SkillListItem> {
  const pin = reviewablePin(row);
  const approved = await approvedVersion(db, row.approvedVersionId);
  const live = row.state === "drifted" ? parseProposedConnectorSkill(row.proposed) : undefined;
  const declined =
    row.declinedReason ?? (live !== undefined && "declined" in live ? live.declined : null);
  return {
    id: row.id,
    uri: row.uri,
    name: row.name,
    displayName: displayName(connectorName, row.name),
    state: row.state,
    description: descriptionOf(pin?.frontmatter ?? row.frontmatter),
    approved: approved ?? null,
    waiting: pin
      ? {
          manifestHash: pin.manifestHash,
          files: pin.manifest.length,
          bytes: pin.manifest.reduce((n, f) => n + f.size, 0),
        }
      : null,
    declinedReason: declined,
    listedAt: row.listedAt.toISOString(),
  };
}

export async function listConnectorSkills(
  db: KaijuDb,
  connectorId: string,
): Promise<SkillListItem[] | undefined> {
  const connector = await connectorRef(db, connectorId);
  if (!connector) return undefined;
  const rows = await skillRows(db, connectorId);
  return Promise.all(rows.map((r) => listItem(db, connector.name, r)));
}

export interface ReviewFinding {
  readonly key: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  readonly severity: string;
  readonly category: string;
  /** The offending line, secrets masked (the scanner's excerpt). */
  readonly excerpt: string;
  /** A Caution finding: acknowledged one by one before Approve. */
  readonly caution: boolean;
}

export interface SkillReviewView {
  readonly skill: SkillListItem;
  /** The Kaiju name an approval gives it (the Catalog skill's, once it has one). */
  readonly kaijuName: string;
  readonly frontmatter: Record<string, unknown>;
  readonly ignoredFields: readonly string[];
  /** The reviewed manifest; null when nothing waits for review. */
  readonly manifestHash: string | null;
  /** Null until the review is opened (files fetched). */
  readonly review: {
    readonly fetchedAt: string;
    readonly files: readonly ConnectorSkillReviewFile[];
    /** null: not scanned yet. */
    readonly verdict: "pass" | "caution" | "block" | null;
    readonly findings: readonly ReviewFinding[];
  } | null;
  /** The approved version's files, for the per-file diff of a changed skill. */
  readonly approvedFiles: readonly ConnectorSkillReviewFile[] | null;
}

function findingsOf(scan: Record<string, unknown> | null): ReviewFinding[] {
  if (scan === null || !Array.isArray(scan.findings)) return [];
  const caution = new Set(cautionKeys(scan));
  return (scan.findings as Record<string, unknown>[]).slice(0, 200).map((f) => {
    const key = findingKey(f);
    return {
      key,
      rule: String(f.rule ?? ""),
      file: String(f.file ?? ""),
      line: Number(f.line ?? 0),
      severity: String(f.severity ?? "caution"),
      category: String(f.category ?? ""),
      excerpt: String(f.excerpt ?? "").slice(0, 500),
      caution: caution.has(key),
    };
  });
}

const reviewView = (r: ReviewRow): NonNullable<SkillReviewView["review"]> => ({
  fetchedAt: r.fetchedAt.toISOString(),
  files: r.files,
  verdict: r.verdict,
  findings: findingsOf(r.scan),
});

export async function skillReviewView(
  db: KaijuDb,
  connectorId: string,
  skillId: string,
): Promise<SkillReviewView | undefined> {
  const connector = await connectorRef(db, connectorId);
  const row = connector ? await skillRow(db, connectorId, skillId) : undefined;
  if (!connector || !row) return undefined;
  const item = await listItem(db, connector.name, row);
  const pin = reviewablePin(row);
  const frontmatter = pin?.frontmatter ?? row.frontmatter;
  const review = pin ? await reviewRow(db, row.id, pin.manifestHash) : undefined;
  const approvedPin = approvedHash(row);
  const approvedReview = approvedPin ? await reviewRow(db, row.id, approvedPin) : undefined;
  return {
    skill: item,
    kaijuName: item.approved?.kaijuName ?? kaijuNameBase(connector.name, row.name),
    frontmatter,
    ignoredFields: Object.keys(frontmatter).filter((k) => !USED_FRONTMATTER.includes(k)),
    manifestHash: pin?.manifestHash ?? null,
    review: review ? reviewView(review) : null,
    approvedFiles: approvedReview?.files ?? null,
  };
}

/** Largest text a file view returns at once (a SKILL.md is at most 1 MiB). */
export const FILE_VIEW_MAX_BYTES = 2 * 1024 * 1024;

export type FileContent =
  | {
      readonly path: string;
      readonly sha256: string;
      readonly size: number;
      readonly text: string;
      readonly truncated: boolean;
    }
  | {
      readonly path: string;
      readonly sha256: string;
      readonly size: number;
      readonly binary: true;
      readonly mimeType?: string;
    };

/**
 * One stored file of the reviewed manifest (`which: "review"`) or of the approved one, as JSON
 * text (escaped by the page, never rendered); a binary by type and size only.
 */
export async function reviewFileContent(
  db: KaijuDb,
  blobs: BlobStore,
  connectorId: string,
  skillId: string,
  path: string,
  which: "review" | "approved",
): Promise<FileContent | undefined | null> {
  const row = await skillRow(db, connectorId, skillId);
  if (!row || !(await connectorRef(db, connectorId))) return undefined;
  const hash =
    which === "approved" ? approvedHash(row) : (reviewablePin(row)?.manifestHash ?? null);
  const review = hash ? await reviewRow(db, row.id, hash) : undefined;
  const file = review?.files.find((f) => f.path === path);
  if (!file) return undefined;
  const base = { path: file.path, sha256: file.sha256, size: file.size };
  if (!file.text)
    return { ...base, binary: true, ...(file.mimeType ? { mimeType: file.mimeType } : {}) };
  const bytes = await storedFile(blobs, file);
  if (bytes === null) return null;
  const shown = bytes.subarray(0, FILE_VIEW_MAX_BYTES);
  return {
    ...base,
    text: new TextDecoder().decode(shown),
    truncated: bytes.length > FILE_VIEW_MAX_BYTES,
  };
}
