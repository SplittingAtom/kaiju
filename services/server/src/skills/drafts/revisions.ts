import { createHash } from "node:crypto";
import {
  and,
  desc,
  eq,
  skillDraftBlobs,
  skillDraftRevisions,
  sql,
  SKILL_DRAFT_REVISION_SUMMARY_MAX,
  SKILL_DRAFT_REVISIONS_KEPT,
  type KaijuTx,
  type SkillDraftRevisionFile,
} from "@kaiju/db";
import { RUN_EVENTS_CHANNEL, encodeSkillDraftHint } from "../../event-stream/notify.js";
import { draftContent } from "./files.js";
import { readAllFiles } from "./records.js";

/**
 * Draft revisions (KOBE-961, skill builder SB-9, SB-D4). Every content change of a draft records
 * the file set after it (path → SHA-256 of the content, the content itself once per draft in
 * `skill_draft_blobs`) with who made it (a member, or a member's agent in a run) and a one-line
 * summary. The last {@link SKILL_DRAFT_REVISIONS_KEPT} are kept; older ones are squashed into the
 * oldest kept one, and content no kept revision or queued edit names goes with them. Every function
 * runs inside the caller's `withTeam` transaction holding the draft's row lock, and names
 * `team_id` too.
 */

export interface RevisionAuthor {
  readonly kind: "member" | "agent";
  /** The member, or the member whose agent it was. */
  readonly userId: string;
  /** The agent's run (agent only). */
  readonly runId?: string;
}

/** Path → SHA-256 of its content. */
export type Manifest = ReadonlyMap<string, string>;

export interface RevisionRow {
  readonly rev: number;
  readonly authorKind: "member" | "agent";
  readonly authorUserId: string;
  readonly runId: string | null;
  readonly summary: string;
  readonly files: Manifest;
  readonly restoredFrom: number | null;
  readonly squashed: number;
  readonly createdAt: Date;
}

export const sha256Hex = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** A summary the column takes: one line, at most 200 characters. */
export function summaryOf(text: string): string {
  // eslint-disable-next-line no-control-regex
  const line = text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim() || "Changed the draft";
  return line.length <= SKILL_DRAFT_REVISION_SUMMARY_MAX
    ? line
    : `${line.slice(0, SKILL_DRAFT_REVISION_SUMMARY_MAX - 1)}…`;
}

const toManifest = (files: readonly SkillDraftRevisionFile[]): Manifest =>
  new Map(files.map((f) => [f.path, f.sha256]));

const fromManifest = (m: Manifest): SkillDraftRevisionFile[] =>
  [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, sha256]) => ({ path, sha256 }));

const revisionColumns = {
  rev: skillDraftRevisions.rev,
  authorKind: skillDraftRevisions.authorKind,
  authorUserId: skillDraftRevisions.authorUserId,
  runId: skillDraftRevisions.runId,
  summary: skillDraftRevisions.summary,
  files: skillDraftRevisions.files,
  restoredFrom: skillDraftRevisions.restoredFrom,
  squashed: skillDraftRevisions.squashed,
  createdAt: skillDraftRevisions.createdAt,
};

const ofDraft = (teamId: string, draftId: string) =>
  and(eq(skillDraftRevisions.teamId, teamId), eq(skillDraftRevisions.draftId, draftId));

/** The kept revisions, newest first. */
export async function listRevisions(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
): Promise<RevisionRow[]> {
  const rows = await tx
    .select(revisionColumns)
    .from(skillDraftRevisions)
    .where(ofDraft(teamId, draftId))
    .orderBy(desc(skillDraftRevisions.rev));
  return rows.map((r) => ({ ...r, files: toManifest(r.files) }));
}

/** The newest revision, or null for a draft that has none yet. */
export async function headRevision(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
): Promise<RevisionRow | null> {
  const [row] = await tx
    .select(revisionColumns)
    .from(skillDraftRevisions)
    .where(ofDraft(teamId, draftId))
    .orderBy(desc(skillDraftRevisions.rev))
    .limit(1);
  return row ? { ...row, files: toManifest(row.files) } : null;
}

/** Stores content once per draft; its hash. */
export async function putBlob(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
  bytes: Uint8Array,
): Promise<string> {
  const sha256 = sha256Hex(bytes);
  const parsed = draftContent(bytes);
  const content =
    "text" in parsed
      ? { textContent: parsed.text, bytes: null }
      : { textContent: null, bytes: parsed.bytes };
  await tx
    .insert(skillDraftBlobs)
    .values({ teamId, draftId, sha256, size: bytes.length, ...content })
    .onConflictDoNothing();
  return sha256;
}

/** One stored content's bytes, or null. */
export async function readBlob(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
  sha256: string,
): Promise<{ readonly bytes: Uint8Array; readonly kind: "text" | "binary" } | null> {
  const [row] = await tx
    .select({ text: skillDraftBlobs.textContent, bytes: skillDraftBlobs.bytes })
    .from(skillDraftBlobs)
    .where(
      and(
        eq(skillDraftBlobs.teamId, teamId),
        eq(skillDraftBlobs.draftId, draftId),
        eq(skillDraftBlobs.sha256, sha256),
      ),
    );
  if (!row) return null;
  return row.bytes
    ? { bytes: new Uint8Array(row.bytes), kind: "binary" }
    : { bytes: new TextEncoder().encode(row.text ?? ""), kind: "text" };
}

/** The draft's files as they are now, stored as content (a draft without a revision yet). */
async function manifestOfFiles(tx: KaijuTx, teamId: string, draftId: string): Promise<Manifest> {
  const out = new Map<string, string>();
  for (const [path, bytes] of await readAllFiles(tx, teamId, draftId))
    out.set(path, await putBlob(tx, teamId, draftId, bytes));
  return out;
}

/** What one change did to the files: written content and deleted paths. */
export interface FileChange {
  readonly written: ReadonlyMap<string, Uint8Array>;
  readonly deleted: readonly string[];
}

/**
 * A draft created before revisions existed (or whose history was lost) gets its current files as
 * a first revision before its next change, so that change can be undone too.
 */
export async function ensureBaseline(
  tx: KaijuTx,
  draft: { readonly teamId: string; readonly id: string; readonly rev: number; updatedBy: string },
): Promise<void> {
  if (await headRevision(tx, draft.teamId, draft.id)) return;
  const files = await manifestOfFiles(tx, draft.teamId, draft.id);
  await insertRevision(tx, draft.teamId, draft.id, draft.rev, {
    author: { kind: "member", userId: draft.updatedBy },
    summary: "The draft before its revision history began",
    files,
  });
}

interface NewRevision {
  readonly author: RevisionAuthor;
  readonly summary: string;
  readonly files: Manifest;
  readonly restoredFrom?: number;
  /** Revisions squashed into this one (carried over when a turn's revision is replaced). */
  readonly squashed?: number;
}

async function insertRevision(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
  rev: number,
  r: NewRevision,
): Promise<void> {
  await tx.insert(skillDraftRevisions).values({
    teamId,
    draftId,
    rev,
    authorKind: r.author.kind,
    authorUserId: r.author.userId,
    runId: r.author.kind === "agent" ? (r.author.runId ?? null) : null,
    summary: summaryOf(r.summary),
    files: fromManifest(r.files),
    restoredFrom: r.restoredFrom ?? null,
    squashed: r.squashed ?? 0,
  });
}

/**
 * Records revision `rev` (the draft's revision after the change): the newest revision's file set
 * with `change` applied (or, without one, the files as they are now), then squashes beyond the
 * kept number and tells open editors (`skill_draft.changed`, on commit).
 */
export async function recordRevision(
  tx: KaijuTx,
  draft: { readonly teamId: string; readonly id: string; readonly rev: number },
  author: RevisionAuthor,
  summary: string,
  change: FileChange | null,
  restoredFrom?: number,
): Promise<void> {
  const head = change ? await headRevision(tx, draft.teamId, draft.id) : null;
  let files: Manifest;
  if (change && head) {
    const next = new Map(head.files);
    for (const path of change.deleted) next.delete(path);
    for (const [path, bytes] of change.written)
      next.set(path, await putBlob(tx, draft.teamId, draft.id, bytes));
    files = next;
  } else {
    files = await manifestOfFiles(tx, draft.teamId, draft.id);
  }
  await insertRevision(tx, draft.teamId, draft.id, draft.rev, {
    author,
    summary,
    files,
    ...(restoredFrom === undefined ? {} : { restoredFrom }),
  });
  await squashOld(tx, draft.teamId, draft.id);
  await notifyDraftChanged(tx, draft.id);
}

/** Two summaries of one agent turn as one line (cut to the column's length). */
export const turnSummary = (before: string, now: string): string =>
  before === now ? now : summaryOf(`${before}; ${now}`);

/**
 * Records an agent's change as its turn's revision (KOBE-962, "each agent turn on a draft becomes
 * one revision"): when the newest revision is this run's own (and not a restore), it is replaced
 * by one at the draft's new revision holding both changes, so the builder shows one diff and one
 * Undo for the whole turn; otherwise a new revision is recorded as {@link recordRevision} does.
 * During the turn nobody else's revision can come between: member edits are held (SB-10) and
 * Undo/restore wait for the turn to end.
 */
export async function recordTurnRevision(
  tx: KaijuTx,
  draft: { readonly teamId: string; readonly id: string; readonly rev: number },
  author: RevisionAuthor & { readonly kind: "agent"; readonly runId: string },
  summary: string,
  change: FileChange,
): Promise<void> {
  const head = await headRevision(tx, draft.teamId, draft.id);
  if (
    !head ||
    head.authorKind !== "agent" ||
    head.runId !== author.runId ||
    head.restoredFrom !== null ||
    head.rev >= draft.rev
  ) {
    await recordRevision(tx, draft, author, summary, change);
    return;
  }
  const files = new Map(head.files);
  for (const path of change.deleted) files.delete(path);
  for (const [path, bytes] of change.written)
    files.set(path, await putBlob(tx, draft.teamId, draft.id, bytes));
  await tx
    .delete(skillDraftRevisions)
    .where(and(ofDraft(draft.teamId, draft.id), eq(skillDraftRevisions.rev, head.rev)));
  await insertRevision(tx, draft.teamId, draft.id, draft.rev, {
    author,
    summary: turnSummary(head.summary, summary),
    files,
    squashed: head.squashed,
  });
  await sweepBlobs(tx, draft.teamId, draft.id);
  await notifyDraftChanged(tx, draft.id);
}

/**
 * Keeps the newest {@link SKILL_DRAFT_REVISIONS_KEPT} revisions: older ones are deleted and
 * counted into the oldest kept one (SB-D4), then content nothing names any more is removed.
 */
export async function squashOld(tx: KaijuTx, teamId: string, draftId: string): Promise<void> {
  const res = await tx.execute<{ gone: number }>(sql`
    WITH ranked AS (
      SELECT rev, squashed, row_number() OVER (ORDER BY rev DESC) AS n
        FROM skill_draft_revisions WHERE team_id = ${teamId} AND draft_id = ${draftId}),
    old AS (
      DELETE FROM skill_draft_revisions r USING ranked k
       WHERE r.team_id = ${teamId} AND r.draft_id = ${draftId} AND r.rev = k.rev
         AND k.n > ${SKILL_DRAFT_REVISIONS_KEPT}
      RETURNING k.squashed)
    SELECT coalesce(sum(1 + squashed), 0)::int AS gone FROM old`);
  const gone = res.rows[0]?.gone ?? 0;
  if (gone === 0) return;
  await tx.execute(sql`
    UPDATE skill_draft_revisions SET squashed = squashed + ${gone}
     WHERE team_id = ${teamId} AND draft_id = ${draftId}
       AND rev = (SELECT min(rev) FROM skill_draft_revisions
                   WHERE team_id = ${teamId} AND draft_id = ${draftId})`);
  await sweepBlobs(tx, teamId, draftId);
}

/** Removes content no kept revision and no queued edit of the draft names. */
export async function sweepBlobs(tx: KaijuTx, teamId: string, draftId: string): Promise<void> {
  await tx.execute(sql`
    DELETE FROM skill_draft_blobs b
     WHERE b.team_id = ${teamId} AND b.draft_id = ${draftId}
       AND NOT EXISTS (
         SELECT 1 FROM skill_draft_revisions r, jsonb_array_elements(r.files) f
          WHERE r.team_id = b.team_id AND r.draft_id = b.draft_id AND f ->> 'sha256' = b.sha256)
       AND NOT EXISTS (
         SELECT 1 FROM skill_draft_queued_edits q
          WHERE q.team_id = b.team_id AND q.draft_id = b.draft_id AND q.sha256 = b.sha256)`);
}

/** Open editors of the draft re-read it once this transaction commits (ids only). */
export async function notifyDraftChanged(tx: KaijuTx, draftId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${RUN_EVENTS_CHANNEL}, ${encodeSkillDraftHint(draftId)})`);
}
