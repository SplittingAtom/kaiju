import { createHash, randomUUID } from "node:crypto";
import {
  and,
  asc,
  eq,
  isForeignKeyViolation,
  threadEntries,
  threads,
  type KaijuTx,
} from "@kaiju/db";
import type { RateLimitRule } from "../rate-limit.js";
import { projectDefaultAgent } from "../projects/run-context.js";
import { resolveAgentPin } from "../agents/versions.js";
import { recordAudit } from "../audit/record.js";
import { isModelEnabled } from "../models/team-store.js";
import { canCreateInProject } from "./references.js";
import { logger } from "../logger.js";
import { threadKey, type BlobStore } from "../retention/blobs.js";
import { copyThreadFolders } from "../projects/attached-folders.js";
import { createThread, findThread, type ThreadError, type Viewer } from "./repository.js";
import { holdFolder } from "./folders.js";
import {
  loadAdminResultGate,
  mayHoldStore,
  redactEntryPayload,
  type AdminResultGate,
} from "./admin-redaction.js";
import { MAX_OUTPUT_BLOB_BYTES } from "./entry-output.js";
import { readOffloadedJson } from "./offloaded-body.js";
import { copyLabels } from "./branches.js";
import {
  forkedAppResultKey,
  planAppCopies,
  storeAppCopies,
  type AppCopy,
} from "../apps/fork-results.js";
import type { ThreadSummary } from "./schemas.js";

/** Entry rows per INSERT (8 columns each: far below Postgres' 65,535 bind parameters). */
const INSERT_CHUNK = 1_000;
/** Longest read of one offloaded body, request and body (as the output route's). */
const BODY_READ_MS = 15_000;

/** Forks per user per window (`POST /v1/threads/:id/fork`): each one copies rows and objects. */
export const FORK_RATE: RateLimitRule = { windowMs: 10 * 60_000, max: 30 };

export type ForkResult = { ok: true; thread: ThreadSummary } | { ok: false; error: ThreadError };

type Row = {
  entryId: string;
  parentId: string | null;
  type: string;
  payload: Record<string, unknown>;
  blobRef: string | null;
  createdAt: Date;
  /** A script stored values earlier on the branch (KOBE-1076, `admin-redaction.ts`). */
  afterStore?: boolean;
};

interface Plan {
  readonly source: ThreadSummaryLike;
  readonly teamId: string;
  readonly newId: string;
  readonly title: string | null | undefined;
  readonly path: readonly Row[];
  /** What a reader's copy keeps hidden; undefined for the owner. */
  readonly gate: AdminResultGate | undefined;
  /** MCP Apps results of the copied entries (KOBE-438). */
  readonly apps: readonly AppCopy[];
}
type ThreadSummaryLike = NonNullable<Awaited<ReturnType<typeof findThread>>>["thread"];

/** Runs `fn` in the viewer's team transaction (the route's `asViewer`). */
export type RunAsViewer = <T>(fn: (tx: KaijuTx, viewer: Viewer) => Promise<T>) => Promise<T>;

/** The fork's own key for an offloaded body: `<prefix>teams/<t>/threads/<new>/entries/<sha256(id)>`. */
export function forkedBlobKey(prefix: string, teamId: string, threadId: string, entryId: string) {
  const name = createHash("sha256").update(entryId).digest("hex");
  return `${prefix}teams/${teamId}/threads/${threadId}/entries/${name}`;
}

/**
 * Forks a thread the viewer may read (their own, or one shared to their project: D23) into a new
 * private thread they own: the entries from the root to `entryId` (default: the leaf) are copied
 * with their ids, so the new thread continues from there. Workspace files and the source's uploads
 * are not copied (they stay the source's, under its retention and holds; review-281 L4). The
 * fork stays in the source's project when the viewer may still create in it, and pins the same
 * agent when they can still start it (else the project's or the team's default).
 *
 * Offloaded entry bodies (KOBE-236) are copied into the new thread's own key tree (S3 server-side
 * copy; deterministic keys, so a retry overwrites) before any row is written, outside every
 * transaction: plan (read) -> copy blobs -> store rows in one transaction. A source under legal
 * hold is read like any other; the copies belong to the new thread and follow its retention. If
 * the rows can't be stored the copies are deleted again. Without object storage, or when a body
 * is not in the source's tree, the fork is refused `entry_offloaded`. A reader's fork reads each
 * offloaded body first: one with a result hidden from the reader is stored redacted, inline, and
 * one that can't be read refuses the fork (KOBE-1076).
 *
 * The fork records its provenance (CE16): `forked_from_thread_id` = the source and
 * `forked_at_entry_id` = the last copied entry, set at INSERT only (KOBE-215). Pi's own `fork` verb
 * is not bridged (it moves Pi to a new session file, `pi-rpc.ts`): the server copies the entries,
 * and the fork's Pi session is rebuilt from them (`session.restore`) when it first runs, so neither
 * thread's sandbox needs to be awake. If the source is purged before the row is written, the
 * foreign key on the link refuses it (23503): answered `thread_not_found`, copies deleted.
 */
export async function forkThread(
  run: RunAsViewer,
  blobs: BlobStore | undefined,
  id: string,
  options: {
    entryId?: string | undefined;
    title?: string | undefined;
    /** The team storage quota's default, for copied MCP Apps results (KOBE-438). */
    quotaDefaultBytes?: number | undefined;
  },
): Promise<ForkResult> {
  let planned;
  try {
    planned = await run(async (tx, viewer) => {
      const plan = await planFork(tx, viewer, id, options);
      if (!plan.ok) return plan;
      // Nothing offloaded: plan and store in one transaction.
      if (
        plan.value.path.every((e) => e.blobRef === null) &&
        plan.value.apps.every((a) => a.storage !== "blob")
      ) {
        return {
          ok: true as const,
          done: await storeFork(tx, viewer, plan.value, new Map(), new Map()),
        };
      }
      return { ok: true as const, plan: plan.value };
    });
  } catch (err) {
    if (isForeignKeyViolation(err, FORK_LINK_FK)) return { ok: false, error: "thread_not_found" };
    throw err;
  }
  if (!planned.ok) return planned;
  if ("done" in planned) return planned.done;
  if (!blobs) return { ok: false, error: "entry_offloaded" };
  return forkWithBodies(run, blobs, id, planned.plan);
}

/** The fork's link to its source; a 23503 on it means the source was purged meanwhile. */
const FORK_LINK_FK = "threads_forked_from_fk";

/** Copies the offloaded bodies into the fork's tree, then stores the rows (see `forkThread`). */
async function forkWithBodies(
  run: RunAsViewer,
  blobs: BlobStore,
  id: string,
  plan: Plan,
): Promise<ForkResult> {
  const copies = new Map<string, string>();
  const appCopies = new Map<string, string>();
  const path: Row[] = [];
  try {
    for (const a of plan.apps) {
      if (a.storage !== "blob" || a.blobRef === null) continue;
      if (!threadKey(blobs.prefix, plan.teamId, id, a.blobRef)) continue; // stays a text card
      const to = forkedAppResultKey(blobs.prefix, plan.teamId, plan.newId, a.newId);
      await blobs.objects.copy(a.blobRef, to);
      appCopies.set(a.newId, to);
    }
    for (const e of plan.path) {
      if (e.blobRef === null) {
        path.push(e);
        continue;
      }
      const checked = threadKey(blobs.prefix, plan.teamId, id, e.blobRef)
        ? await offloadedForReader(blobs, plan, id, e, e.blobRef)
        : undefined;
      if (checked === undefined) {
        await removeCopies(blobs, copies);
        await removeCopies(blobs, appCopies);
        return { ok: false, error: "entry_offloaded" };
      }
      path.push(checked);
      if (checked.blobRef === null) continue;
      const to = forkedBlobKey(blobs.prefix, plan.teamId, plan.newId, e.entryId);
      await blobs.objects.copy(e.blobRef, to);
      copies.set(e.entryId, to);
    }
  } catch (err) {
    await removeCopies(blobs, copies);
    await removeCopies(blobs, appCopies);
    // The source may have been purged, its bodies with it, while they were copied (review-281 L2).
    const gone = await run(async (tx, viewer) => (await findThread(tx, viewer, id)) === null);
    if (gone) return { ok: false, error: "thread_not_found" };
    throw err;
  }
  try {
    const stored = await run((tx, viewer) =>
      storeFork(tx, viewer, { ...plan, path }, copies, appCopies),
    );
    if (!stored.ok) {
      await removeCopies(blobs, copies);
      await removeCopies(blobs, appCopies);
    }
    return stored;
  } catch (err) {
    await removeCopies(blobs, copies);
    await removeCopies(blobs, appCopies);
    if (isForeignKeyViolation(err, FORK_LINK_FK)) return { ok: false, error: "thread_not_found" };
    throw err;
  }
}

/**
 * An offloaded entry as it is copied: unchanged for the owner. For a reader its body is read, as
 * the row can't say whether it holds a hidden result: a hidden one becomes a redacted inline row
 * (no body is copied). Undefined when the body can't be read (fail closed).
 */
async function offloadedForReader(
  blobs: BlobStore,
  plan: Plan,
  threadId: string,
  row: Row,
  key: string,
): Promise<Row | undefined> {
  if (plan.gate === undefined) return row;
  const read = await readOffloadedJson(
    blobs,
    { teamId: plan.teamId, threadId, entryId: row.entryId, reader: "fork" },
    key,
    MAX_OUTPUT_BLOB_BYTES,
    AbortSignal.timeout(BODY_READ_MS),
  );
  if (!read.ok) return undefined;
  const payload = redactEntryPayload(read.body, plan.gate, row.afterStore === true);
  return payload === undefined ? row : { ...row, payload, blobRef: null };
}

async function removeCopies(blobs: BlobStore, copies: ReadonlyMap<string, string>): Promise<void> {
  if (copies.size === 0) return;
  await blobs.objects
    .delete([...copies.values()])
    .catch((err: unknown) =>
      logger.warn({ err }, "could not remove blobs copied for a failed fork"),
    );
}

async function planFork(
  tx: KaijuTx,
  viewer: Viewer,
  id: string,
  options: {
    entryId?: string | undefined;
    title?: string | undefined;
    quotaDefaultBytes?: number | undefined;
  },
): Promise<{ ok: true; value: Plan } | { ok: false; error: ThreadError }> {
  const found = await findThread(tx, viewer, id);
  if (!found || found.thread.isTest) return { ok: false, error: "thread_not_found" };
  const source = found.thread;
  if (source.deletedAt) return { ok: false, error: "thread_in_trash" };

  const rows: Row[] = await tx
    .select({
      entryId: threadEntries.entryId,
      parentId: threadEntries.parentId,
      type: threadEntries.type,
      payload: threadEntries.payload,
      blobRef: threadEntries.blobRef,
      createdAt: threadEntries.createdAt,
    })
    .from(threadEntries)
    .where(and(eq(threadEntries.teamId, viewer.teamId), eq(threadEntries.threadId, id)))
    .orderBy(asc(threadEntries.seq));
  const byId = new Map(rows.map((r) => [r.entryId, r]));
  const target = options.entryId ?? source.leafEntryId;
  if (options.entryId !== undefined && !byId.has(options.entryId)) {
    return { ok: false, error: "entry_not_found" };
  }
  const path: Row[] = [];
  for (let at = target ? byId.get(target) : undefined; at;) {
    path.unshift(at);
    at = at.parentId === null ? undefined : byId.get(at.parentId);
  }
  // Every fork has a fork point, so it can always say it is one (even once its source is gone).
  if (path.length === 0) return { ok: false, error: "nothing_to_fork" };
  // KOBE-623 (KA6): a reader's copy keeps Kaiju admin results hidden as they were to the reader.
  const gate = await loadAdminResultGate(tx, viewer, source.ownerUserId);
  let afterStore = false;
  const copied = path.map((row) => {
    const payload = redactEntryPayload(row.payload, gate, afterStore);
    const out = { ...row, afterStore, ...(payload === undefined ? {} : { payload }) };
    if (mayHoldStore(row)) afterStore = true;
    return out;
  });
  return {
    ok: true,
    value: {
      source,
      teamId: viewer.teamId,
      newId: randomUUID(),
      title: options.title,
      path: copied,
      gate,
      apps: await planAppCopies(tx, viewer.teamId, id, path, options.quotaDefaultBytes),
    },
  };
}

/**
 * The source's folder for the fork (KOBE-534, TF9: a fork starts in its source's folder, whoever
 * owns the source), held against deletion until commit; null when it was deleted since the plan.
 */
async function sourceFolder(
  tx: KaijuTx,
  viewer: Viewer,
  folderId: string | null,
): Promise<string | null> {
  if (folderId === null) return null;
  return (await holdFolder(tx, viewer.teamId, folderId)) ? folderId : null;
}

async function storeFork(
  tx: KaijuTx,
  viewer: Viewer,
  plan: Plan,
  copies: ReadonlyMap<string, string>,
  appCopies: ReadonlyMap<string, string>,
): Promise<ForkResult> {
  const { source, path } = plan;
  const forkPoint = path.at(-1)?.entryId;
  if (forkPoint === undefined) return { ok: false, error: "nothing_to_fork" };
  if (copies.size > 0 || appCopies.size > 0) {
    // Time passed while the bodies were copied: the viewer must still be able to read the source.
    const again = await findThread(tx, viewer, source.id);
    if (!again || again.thread.isTest) return { ok: false, error: "thread_not_found" };
    if (again.thread.deletedAt) return { ok: false, error: "thread_in_trash" };
  }
  const projectId =
    source.projectId !== null && (await canCreateInProject(tx, viewer, source.projectId))
      ? source.projectId
      : null;
  let pin = await resolveAgentPin(tx, viewer, source.agentId);
  if (!pin.ok) {
    pin = await resolveAgentPin(tx, viewer, await projectDefaultAgent(tx, viewer, projectId));
    if (!pin.ok) pin = { ok: true, value: null };
  }
  const model =
    source.modelAlias !== null && (await isModelEnabled(tx, viewer.teamId, source.modelAlias))
      ? source.modelAlias
      : null;
  const created = await createThread(tx, {
    id: plan.newId,
    teamId: viewer.teamId,
    ownerUserId: viewer.userId,
    projectId,
    agent: pin.value,
    title: plan.title ?? source.title,
    modelAlias: model,
    thinkingLevel: source.thinkingLevel ?? null,
    forkedFrom: { threadId: source.id, entryId: forkPoint },
    folderId: await sourceFolder(tx, viewer, source.folderId ?? null),
  });
  await copyThreadFolders(tx, viewer, source.id, created.thread_id);
  // In chunks, in path order (append order): one INSERT is capped at 65,535 bind parameters.
  for (let i = 0; i < path.length; i += INSERT_CHUNK) {
    await tx.insert(threadEntries).values(
      path.slice(i, i + INSERT_CHUNK).map((e) => ({
        teamId: viewer.teamId,
        threadId: created.thread_id,
        entryId: e.entryId,
        parentId: e.parentId,
        type: e.type,
        payload: e.payload,
        blobRef: copies.get(e.entryId) ?? null,
        createdAt: e.createdAt,
      })),
    );
  }
  await storeAppCopies(tx, viewer.teamId, created.thread_id, plan.apps, appCopies);
  // CT9 (Q12): the copied path keeps its labels, same entry ids.
  await copyLabels(
    tx,
    viewer,
    source.id,
    created.thread_id,
    path.map((e) => e.entryId),
  );
  await tx
    .update(threads)
    .set({ leafEntryId: forkPoint })
    .where(and(eq(threads.teamId, viewer.teamId), eq(threads.id, created.thread_id)));
  await recordAudit(tx, {
    action: "thread.forked",
    teamId: viewer.teamId,
    target: {
      threadId: created.thread_id,
      sourceThreadId: source.id,
      projectId,
      entries: path.length,
    },
  });
  return {
    ok: true,
    thread: {
      ...created,
      leaf_entry_id: forkPoint,
      // The viewer just read the source.
      forked_from_thread_id: source.id,
      forked_from_title: source.title,
    },
  };
}
