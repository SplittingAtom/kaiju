import {
  APPROVAL_TTL_MS,
  MEMORY_INDEX_FILE,
  MEMORY_INDEX_MAX_LINES,
  type MemoryScope,
  type MemoryToolsResponse,
  type PolicyDecision,
  type RecallInput,
  type RememberInput,
  type RunMemoryContext,
  type RunSemanticMemoryItem,
  type SemanticMemoryScope,
  type ShowMemoryItemInput,
} from "@kaiju/protocol";
import {
  and,
  eq,
  memoryDocVersions,
  memoryDocs,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import type { Logger } from "pino";
import {
  approvalHolds,
  hasApproval,
  noPromptCode,
  recordDeniedWrite,
} from "../approvals/server-write.js";
import type { ApprovalVerifier } from "../approvals/verify.js";
import { recordAudit } from "../audit/record.js";
import { AppendError, appendRunEventsInTx, withAppendTx } from "../event-stream/append.js";
import type { BlobStore } from "../retention/blobs.js";
import type { ApprovalBroker } from "../sandbox-wire/types.js";
import { canAccessProject, projectMemoryAccess } from "./access.js";
import {
  MemoryStorageError,
  listMemory,
  currentObject,
  readCurrent,
  writeMemory,
  type ListedDoc,
  type MemoryTarget,
} from "./store.js";
import { searchFiles, type Reresolve } from "./search.js";
import { recallItems, showItem, type RecallEmbedder } from "./items/recall-items.js";
import { readSwitches } from "./switches.js";
import { readRunMemoryPlan } from "../agents/run-memory.js";

/**
 * The server side of the sandbox's `remember` and `recall` tools (KOBE-156, spec D24; contract
 * KOBE-153). The connection has already checked what only it knows (capability, run lease, and for
 * `memory.put` that this `remember` call was allowed here with the same input hash, D-3); this
 * module re-checks everything in the database and does the work.
 *
 * - **Personal** (`user`) writes apply at once and append `memory.updated` (Undo, KOBE-153).
 * - **Project** writes need the signed approval of exactly this call (approvals/verify.ts): if the
 *   policy check already got one it is verified and consumed now; otherwise an approval is asked
 *   through the normal broker, the sandbox is answered `pending_approval`, and the write is applied
 *   (and `memory.updated` appended) when it is approved. A denied, expired or ended approval
 *   writes nothing.
 * - The project is the thread's project, never a name the sandbox sends; reading needs view access
 *   (`canAccessProject`), a project write needs edit (PR6: editor, owner, team admin; a reader's
 *   `remember` into the project is refused `not_allowed` with a plain reason, personal memory
 *   still works). A scope is usable only while both switch levels allow it.
 * - Idempotent on (run, tool call): a repeat answers the stored version without a second write.
 * - Audit: `memory.written` (ids, versions, sizes) and refusals as `sandbox.memory_refused`
 *   (reason only); never paths or content.
 */

export interface MemoryAgentDeps {
  readonly db: KaijuDb;
  readonly blobs: BlobStore | undefined;
  readonly runMaxEvents: number;
  readonly approvals: ApprovalBroker;
  readonly verifier: ApprovalVerifier | undefined;
  readonly log: Logger;
  /** `recall({ query })`'s query embedding (KOBE-664); absent: keyword recall. */
  readonly embeddings?: RecallEmbedder;
}

export type MemoryReply = MemoryToolsResponse extends infer R
  ? R extends { id: string }
    ? Omit<R, "id">
    : never
  : never;

export type MemoryRefusal =
  | "run_not_active"
  | "not_allowed"
  | "memory_disabled"
  | "no_project"
  | "not_a_member"
  | "approval_denied";

export interface MemoryCaller {
  readonly teamId: string;
  readonly userId: string;
  readonly runId: string;
  readonly threadId: string;
}

export interface PutRequest extends MemoryCaller {
  readonly connectionId: string;
  readonly toolCallId: string;
  readonly input: RememberInput;
  /** Aborts when the connection or run ends (resolves a pending approval as denied). */
  readonly signal: AbortSignal;
  /** Called for each refusal the caller should audit (the module never audits these itself). */
  readonly refused: (reason: MemoryRefusal, scope: MemoryScope) => void;
}

export interface PutOutcome {
  /** The answer for the sandbox. */
  readonly reply: Promise<MemoryReply>;
  /** Settles when all work is over (a project write after `pending_approval` outlives `reply`). */
  readonly done: Promise<void>;
}

const fail = (code: string, message: string): MemoryReply => ({
  ok: false,
  error: { code, message },
});

const NOT_ACTIVE = fail("not_allowed", "The run has ended, so nothing was remembered.");
const NO_PROJECT = fail("not_allowed", "This conversation is not in a project.");
const NOT_MEMBER = fail("not_allowed", "You are not a member of this project.");
const READER = fail(
  "not_allowed",
  "You can read this project's memory but not change it: remembering into the project needs " +
    "editor or owner. Personal memory still works.",
);
const DISABLED = (scope: MemoryScope) =>
  fail("memory_disabled", `${scope === "user" ? "Memory" : "Project memory"} is turned off.`);
const NO_STORAGE = fail("storage_failed", "Memory storage is not available. Try again.");

type Gate =
  | { readonly ok: true; readonly target: MemoryTarget }
  | { readonly ok: false; readonly reason: MemoryRefusal; readonly reply: MemoryReply };

/** Run active and owned by the caller; the thread's project. Undefined: not found or ended. */
async function loadRun(
  tx: KaijuTx,
  c: MemoryCaller,
): Promise<{ projectId: string | null } | undefined> {
  // A compaction (KOBE-213) makes no tool calls: refused from the database, not only the lease.
  const res = await tx.execute<{ status: string; kind: string; project_id: string | null }>(sql`
    SELECT r.status, r.kind, t.project_id FROM runs r
      JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${c.teamId} AND r.id = ${c.runId} AND r.thread_id = ${c.threadId}
       AND t.owner_user_id = ${c.userId}`);
  const row = res.rows[0];
  if (row?.status !== "running" && row?.status !== "waiting_approval") return undefined;
  if (row.kind !== "message") return undefined;
  return { projectId: row.project_id };
}

/** Every check between the sandbox's request and the store, in one transaction's view. */
async function gate(
  tx: KaijuTx,
  deps: MemoryAgentDeps,
  c: MemoryCaller,
  scope: MemoryScope,
): Promise<Gate> {
  const run = await loadRun(tx, c);
  if (!run) return { ok: false, reason: "run_not_active", reply: NOT_ACTIVE };
  if (!(await readSwitches(tx, c.teamId)).effective[scope]) {
    return { ok: false, reason: "memory_disabled", reply: DISABLED(scope) };
  }
  if (scope === "user") return { ok: true, target: { scope, ownerUserId: c.userId } };
  if (run.projectId === null) return { ok: false, reason: "no_project", reply: NO_PROJECT };
  const access = await projectMemoryAccess(tx, c.teamId, c.userId, run.projectId);
  if (access === "none") return { ok: false, reason: "not_a_member", reply: NOT_MEMBER };
  if (access !== "write") return { ok: false, reason: "not_allowed", reply: READER };
  return { ok: true, target: { scope, projectId: run.projectId } };
}

/** The version this tool call already wrote, if any. */
async function replayOf(tx: KaijuTx, c: MemoryCaller, toolCallId: string) {
  const [row] = await tx
    .select({
      scope: memoryDocs.scope,
      path: memoryDocs.path,
      version: memoryDocVersions.version,
    })
    .from(memoryDocVersions)
    .innerJoin(
      memoryDocs,
      and(
        eq(memoryDocs.teamId, memoryDocVersions.teamId),
        eq(memoryDocs.id, memoryDocVersions.docId),
      ),
    )
    .where(
      and(
        eq(memoryDocVersions.teamId, c.teamId),
        eq(memoryDocVersions.runId, c.runId),
        eq(memoryDocVersions.toolCallId, toolCallId),
      ),
    );
  return row;
}

function replyFor(prior: { scope: MemoryScope; path: string; version: number }): MemoryReply {
  return {
    ok: true,
    op: "put",
    status: "applied",
    scope: prior.scope,
    path: prior.path,
    version: prior.version,
    ...(prior.version > 1 ? { previous_version: prior.version - 1 } : {}),
  };
}

async function appendUpdated(
  tx: KaijuTx,
  deps: MemoryAgentDeps,
  c: MemoryCaller,
  payload: Record<string, unknown>,
): Promise<void> {
  const run = await tx.execute<{ last_seq: number }>(sql`
    SELECT last_seq FROM runs WHERE team_id = ${c.teamId} AND id = ${c.runId}`);
  // Keep room for the terminal event (as the ingest does); the write stands without its event.
  if ((run.rows[0]?.last_seq ?? deps.runMaxEvents) + 2 > deps.runMaxEvents) {
    deps.log.warn({ run_id: c.runId }, "memory.updated skipped: the run is at its event cap");
    return;
  }
  await appendRunEventsInTx(tx, c.teamId, c.runId, [{ type: "memory.updated", payload }]);
}

type Applied =
  | { readonly kind: "reply"; readonly reply: MemoryReply }
  | { readonly kind: "refused"; readonly reason: MemoryRefusal; readonly reply: MemoryReply };

/** Gate, replay check, write, audit and event: one transaction. */
async function applyInTx(
  deps: MemoryAgentDeps,
  req: PutRequest,
  blobs: BlobStore,
): Promise<Applied> {
  const { input } = req;
  return withAppendTx(deps.db, req.teamId, async (tx): Promise<Applied> => {
    // One writer per tool call, so a duplicate frame can't write twice.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`memory:${req.runId}:${req.toolCallId}`}, 0))`,
    );
    const g = await gate(tx, deps, req, input.scope);
    if (!g.ok) return { kind: "refused", reason: g.reason, reply: g.reply };
    const prior = await replayOf(tx, req, req.toolCallId);
    if (prior) return { kind: "reply", reply: replyFor(prior) };
    const written = await writeMemory(
      tx,
      blobs,
      req.teamId,
      g.target,
      {
        path: input.path,
        content: input.content,
        ...(input.mode === undefined ? {} : { mode: input.mode }),
      },
      { kind: "agent", userId: req.userId, runId: req.runId, toolCallId: req.toolCallId },
    );
    if (!written.ok) {
      const code = written.code === "version_conflict" ? "storage_failed" : written.code;
      return { kind: "reply", reply: fail(code, written.message) };
    }
    await recordAudit(tx, {
      action: "memory.written",
      actor: { kind: "user", id: req.userId },
      teamId: req.teamId,
      target: {
        scope: input.scope,
        memoryDocId: written.docId,
        version: written.version,
        ...(written.previousVersion === undefined
          ? {}
          : { previousVersion: written.previousVersion }),
        actorKind: "agent",
        sizeBytes: written.sizeBytes,
      },
    });
    await appendUpdated(tx, deps, req, {
      scope: input.scope,
      memory_doc_id: written.docId,
      path: input.path,
      version: written.version,
      ...(written.previousVersion === undefined
        ? {}
        : { previous_version: written.previousVersion }),
      tool_call_id: req.toolCallId,
      mode: input.mode ?? "replace",
    });
    return {
      kind: "reply",
      reply: {
        ok: true,
        op: "put",
        status: "applied",
        scope: input.scope,
        path: input.path,
        version: written.version,
        ...(written.previousVersion === undefined
          ? {}
          : { previous_version: written.previousVersion }),
      },
    };
  });
}

/** Applies a write; storage and run-end failures become replies, never throws. */
async function apply(deps: MemoryAgentDeps, req: PutRequest): Promise<Applied> {
  if (!deps.blobs) return { kind: "reply", reply: NO_STORAGE };
  try {
    return await applyInTx(deps, req, deps.blobs);
  } catch (err) {
    if (err instanceof AppendError && err.code === "run_finished") {
      return { kind: "refused", reason: "run_not_active", reply: NOT_ACTIVE };
    }
    deps.log.error(
      { err, run_id: req.runId, storage: err instanceof MemoryStorageError },
      "memory.put failed",
    );
    return { kind: "reply", reply: NO_STORAGE };
  }
}

function finish(req: PutRequest, applied: Applied): MemoryReply {
  if (applied.kind === "refused") req.refused(applied.reason, req.input.scope);
  return applied.reply;
}

const projectDecision = (): Extract<PolicyDecision, { effect: "require_approval" }> => ({
  effect: "require_approval",
  // The broker sets the real expiry (1 h, D29); this one is only the engine's field.
  expires_at: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
  risk: "write",
  reasons: [
    {
      code: "risk_write",
      stage: "risk_class",
      message: "remember writes memory shared with the project, which needs your approval.",
    },
  ],
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A project write: signed approval first (existing, or asked now), then the write. */
function putProject(deps: MemoryAgentDeps, req: PutRequest): PutOutcome {
  const answer = deferred<MemoryReply>();
  const done = (async () => {
    // Early gate: a non-member or disabled scope never creates an approval card; a repeat of a
    // call that was already applied answers its version.
    const early = await withTeam(deps.db, req.teamId, async (tx) => ({
      gate: await gate(tx, deps, req, "project"),
      prior: await replayOf(tx, req, req.toolCallId),
    }));
    if (!early.gate.ok) {
      req.refused(early.gate.reason, "project");
      answer.resolve(early.gate.reply);
      return;
    }
    if (early.prior) {
      answer.resolve(replyFor(early.prior));
      return;
    }
    if (await hasApproval(deps.db, req)) {
      // The policy check already asked: apply only if that signed approval covers this input.
      if (await approvalHolds(deps.verifier, req, "remember", req.input)) {
        answer.resolve(finish(req, await apply(deps, req)));
      } else {
        req.refused("approval_denied", "project");
        answer.resolve(fail("not_allowed", "This write was not approved."));
      }
      return;
    }
    // D32: a run in `auto` mode (and every scheduled run) never waits for a person: what would
    // ask is denied at once and reported as a skipped action (`policy.denied`).
    const noPrompt = await noPromptCode(deps.db, req);
    if (noPrompt) {
      await recordDeniedWrite(deps.db, deps.log, req, "remember", deps.runMaxEvents, noPrompt);
      req.refused("approval_denied", "project");
      answer.resolve(
        fail(
          "not_allowed",
          "This run does not wait for approvals, so the project write was skipped.",
        ),
      );
      return;
    }
    const outcome = await deps.approvals.request(
      {
        teamId: req.teamId,
        userId: req.userId,
        connectionId: req.connectionId,
        runId: req.runId,
        threadId: req.threadId,
        toolCallId: req.toolCallId,
        tool: "remember",
        input: req.input as unknown as Record<string, unknown>,
        decision: projectDecision(),
        signal: req.signal,
      },
      () =>
        answer.resolve({
          ok: true,
          op: "put",
          status: "pending_approval",
          scope: "project",
          path: req.input.path,
        }),
    );
    if (
      outcome.decision === "deny" ||
      !(await approvalHolds(deps.verifier, req, "remember", req.input))
    ) {
      req.refused("approval_denied", "project");
      answer.resolve(
        fail(
          "not_allowed",
          outcome.decision === "deny" ? outcome.message : "This write was not approved.",
        ),
      );
      return;
    }
    const applied = await apply(deps, req);
    // Only reaches the sandbox when the approval was immediate; otherwise `pending_approval` went first.
    answer.resolve(finish(req, applied));
  })().catch((err: unknown) => {
    deps.log.error({ err, run_id: req.runId }, "project memory write failed");
    answer.resolve(NO_STORAGE);
  });
  return { reply: answer.promise, done };
}

/** `memory.put`: see the module header. Never throws. */
export function putMemory(deps: MemoryAgentDeps, req: PutRequest): PutOutcome {
  if (req.input.scope === "project") return putProject(deps, req);
  const reply = (async () => finish(req, await apply(deps, req)))();
  return { reply, done: reply.then(() => undefined) };
}

// ------------------------------------------------------------------------------------- recall

export interface ReadRequest extends MemoryCaller {
  readonly input: RecallInput;
  readonly refused: (reason: MemoryRefusal, scope?: MemoryScope) => void;
}

async function targetsFor(
  tx: KaijuTx,
  req: ReadRequest,
): Promise<{ targets: MemoryTarget[] } | { fail: MemoryReply; reason: MemoryRefusal }> {
  const run = await loadRun(tx, req);
  if (!run) return { fail: NOT_ACTIVE, reason: "run_not_active" };
  const switches = (await readSwitches(tx, req.teamId)).effective;
  const wanted: MemoryScope[] = req.input.scope ? [req.input.scope] : ["user", "project"];
  const targets: MemoryTarget[] = [];
  for (const scope of wanted) {
    if (!switches[scope]) {
      if (req.input.scope) return { fail: DISABLED(scope), reason: "memory_disabled" };
      continue;
    }
    if (scope === "user") {
      targets.push({ scope, ownerUserId: req.userId });
      continue;
    }
    const access = canAccessProject;
    if (run.projectId === null || !(await access(tx, req.teamId, req.userId, run.projectId))) {
      if (req.input.scope) {
        return run.projectId === null
          ? { fail: NO_PROJECT, reason: "no_project" }
          : { fail: NOT_MEMBER, reason: "not_a_member" };
      }
      continue;
    }
    targets.push({ scope, projectId: run.projectId });
  }
  return { targets };
}

/**
 * `memory.read`. Never throws. The checks and the doc listing run in one short team transaction;
 * the bodies are read after it commits (KOBE-240, `search.ts`: the race with changes in between,
 * and the one re-resolve of a vanished object under the same checks).
 */
export async function readMemory(
  deps: Pick<MemoryAgentDeps, "db" | "blobs" | "log" | "embeddings">,
  req: ReadRequest,
): Promise<MemoryReply> {
  if (!deps.blobs) return readItemsOnly(deps, req);
  const blobs = deps.blobs;
  try {
    const listed = await withTeam(deps.db, req.teamId, async (tx) => {
      const t = await targetsFor(tx, req);
      if ("fail" in t) return t;
      const docs: ListedDoc[] = [];
      for (const target of t.targets) docs.push(...(await listMemory(tx, req.teamId, target)));
      return { docs };
    });
    if ("fail" in listed) {
      req.refused(listed.reason, req.input.scope);
      return listed.fail;
    }
    const reresolve: Reresolve = (doc) =>
      withTeam(deps.db, req.teamId, async (tx) => {
        const t = await targetsFor(tx, req);
        const target = "fail" in t ? undefined : t.targets.find((x) => x.scope === doc.scope);
        return target ? currentObject(tx, req.teamId, target, doc.id) : undefined;
      });
    const found = await searchFiles({ blobs, reresolve }, req.input, listed.docs);
    if (req.input.path !== undefined && found.files.length === 0) {
      return fail("not_found", "There is no such memory file.");
    }
    const items = await readItems(deps, req);
    return {
      ok: true,
      op: "read",
      files: found.files,
      truncated: found.truncated,
      // Only when some matched: a Notes-only answer stays exactly as before KOBE-399.
      ...(items === undefined || items.length === 0 ? {} : { items }),
    };
  } catch (err) {
    deps.log.error({ err, run_id: req.runId }, "memory.read failed");
    return NO_STORAGE;
  }
}

/**
 * KOBE-399: the saved memories a `recall({ query })` without `scope` answers before the Notes
 * files (`items/recall-items.ts`). Its own short transaction after the Notes listing, then
 * (KOBE-664) the query embedding and the vector leg outside it; a failure leaves the items out
 * (logged) and never costs the Notes answer. A missing or failing embedding means keyword items.
 */
async function readItems(
  deps: Pick<MemoryAgentDeps, "db" | "log" | "embeddings">,
  req: ReadRequest,
): Promise<RunSemanticMemoryItem[] | undefined> {
  const { query, scope, path } = req.input;
  if (query === undefined || scope !== undefined || path !== undefined) return undefined;
  try {
    return await recallItems(deps.db, req, query, deps.embeddings);
  } catch (err) {
    deps.log.error({ err, run_id: req.runId }, "recall over memory items failed");
    return undefined;
  }
}

/**
 * Without blob storage the Notes can't be read, but saved memories live in Postgres: an unscoped
 * `recall({ query })` still answers them (no files); anything else is `storage_failed`.
 */
async function readItemsOnly(
  deps: Pick<MemoryAgentDeps, "db" | "log" | "embeddings">,
  req: ReadRequest,
): Promise<MemoryReply> {
  const { query, scope, path } = req.input;
  if (query === undefined || scope !== undefined || path !== undefined) return NO_STORAGE;
  try {
    if (!(await withTeam(deps.db, req.teamId, (tx) => loadRun(tx, req)))) {
      req.refused("run_not_active");
      return NOT_ACTIVE;
    }
  } catch (err) {
    deps.log.error({ err, run_id: req.runId }, "memory.read failed");
    return NO_STORAGE;
  }
  const items = await readItems(deps, req);
  if (items === undefined) return NO_STORAGE;
  return { ok: true, op: "read", files: [], truncated: false, items };
}

// ------------------------------------------------------------------------------ show_memory_item

export interface ShowRequest extends MemoryCaller {
  readonly input: ShowMemoryItemInput;
  /** The scope of an item an earlier `recall` of this run answered (kept by the connection). */
  readonly recalled: (id: string) => SemanticMemoryScope | undefined;
  readonly refused: (reason: MemoryRefusal) => void;
}

const UNKNOWN_ITEM = fail(
  "not_found",
  "That memory is not in this run's context or an earlier recall answer. Recall it first.",
);

/**
 * `memory.show` (KOBE-399): one saved memory, read-only, for an id this run was given or
 * recalled (`showItem`). The run must be active and the agent version's memory not `off`. Never
 * throws; never writes.
 */
export async function showMemory(
  deps: Pick<MemoryAgentDeps, "db" | "log">,
  req: ShowRequest,
): Promise<MemoryReply> {
  try {
    const shown = await withTeam(deps.db, req.teamId, async (tx) => {
      if (!(await loadRun(tx, req))) return "ended" as const;
      const plan = await readRunMemoryPlan(tx, req);
      if (!plan.notes) return "off" as const;
      return showItem(tx, req, req.input.id, req.recalled, plan.semantic);
    });
    if (shown === "ended") {
      req.refused("run_not_active");
      return NOT_ACTIVE;
    }
    if (shown === "off") {
      req.refused("memory_disabled");
      return fail("memory_disabled", "Memory is turned off for this agent.");
    }
    return shown === undefined ? UNKNOWN_ITEM : { ok: true, op: "show", item: shown };
  } catch (err) {
    deps.log.error({ err, run_id: req.runId }, "memory.show failed");
    return NO_STORAGE;
  }
}

// ------------------------------------------------------------------------------ run.start

/** `MEMORY.md` as a run gets it: cut to its first 200 lines (exported for the preview, KOBE-956). */
export const indexOf = (content: string) => {
  const lines = content === "" ? [] : content.split("\n");
  return lines.length > MEMORY_INDEX_MAX_LINES
    ? { content: lines.slice(0, MEMORY_INDEX_MAX_LINES).join("\n"), truncated: true }
    : { content, truncated: false };
};

/**
 * `run.start.memory` (KOBE-153): the scopes enabled for this run and each one's `MEMORY.md`
 * (cut to 200 lines, `truncated` says so; empty at version 0 when there is none yet). A disabled
 * scope, or `project` without a project the user belongs to, is absent. Reads under the team's
 * RLS; the caller treats a throw as "no memory context" (the server still enforces every call).
 */
export async function buildRunMemory(
  deps: Pick<MemoryAgentDeps, "db" | "blobs">,
  caller: { teamId: string; userId: string; threadId: string },
): Promise<RunMemoryContext> {
  return withTeam(deps.db, caller.teamId, async (tx) => {
    const effective = (await readSwitches(tx, caller.teamId)).effective;
    const targets: MemoryTarget[] = [];
    if (effective.user) targets.push({ scope: "user", ownerUserId: caller.userId });
    if (effective.project) {
      const res = await tx.execute<{ project_id: string | null }>(sql`
        SELECT project_id FROM threads
         WHERE team_id = ${caller.teamId} AND id = ${caller.threadId}`);
      const projectId = res.rows[0]?.project_id;
      const access = canAccessProject;
      if (projectId && (await access(tx, caller.teamId, caller.userId, projectId))) {
        targets.push({ scope: "project", projectId });
      }
    }
    const indexes: RunMemoryContext["indexes"] = [];
    for (const target of targets) {
      indexes.push({
        scope: target.scope,
        ...(await loadIndex(tx, deps.blobs, caller.teamId, target)),
      });
    }
    return { scopes: targets.map((t) => t.scope), indexes };
  });
}

/**
 * One scope's live docs and its current `MEMORY.md` text (null when there is none, or no blob
 * storage), read as {@link buildRunMemory} reads them; the preview (KOBE-956) lists the rest as
 * topics.
 */
export async function readIndexDoc(
  tx: KaijuTx,
  blobs: BlobStore | undefined,
  teamId: string,
  target: MemoryTarget,
): Promise<{ docs: ListedDoc[]; doc: ListedDoc | undefined; raw: string | null }> {
  const docs = await listMemory(tx, teamId, target);
  const doc = docs.find((d) => d.path === MEMORY_INDEX_FILE);
  const raw = doc && blobs ? await readCurrent(tx, blobs, teamId, doc) : null;
  return { docs, doc, raw };
}

async function loadIndex(
  tx: KaijuTx,
  blobs: BlobStore | undefined,
  teamId: string,
  target: MemoryTarget,
) {
  const { doc, raw } = await readIndexDoc(tx, blobs, teamId, target);
  if (!doc || raw === null) return { content: "", version: 0, truncated: false };
  // Provenance for the model (KOBE-157): a panel edit is a person; an agent write into project
  // memory only lands after a member approved it.
  const writtenBy = doc.actorKind === "agent" ? ("agent" as const) : ("person" as const);
  return { ...indexOf(raw), version: doc.currentVersion, written_by: writtenBy };
}
