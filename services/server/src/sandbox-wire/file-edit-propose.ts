import { createHash, randomUUID } from "node:crypto";
import { sql, type KaijuDb, type KaijuTx } from "@kaiju/db";
import {
  CAPABILITY_FILE_EDITS,
  FILE_EDIT_CONTENT_MAX_BYTES,
  FILE_EDIT_EVENT_PAYLOAD_MAX_BYTES,
  jsonByteLength,
  utf8ByteLength,
  PROJECT_FILE_MAX_BYTES,
  projectFilesMax,
  fileEditProposedPayloadSchema,
  workspaceToolPath,
  type FileEditProposedPayload,
} from "@kaiju/protocol";
import { type FileEditProposeFrame, type ServerToSandboxFrame } from "@kaiju/protocol/sandbox-wire";
import type { Logger } from "pino";
import { appendRunEventsInTx, withAppendTx } from "../event-stream/append.js";
import { loadAccess } from "../projects/access.js";
import { agentPlace, type PlaceRefusal } from "../projects/agent-places.js";
import { tooManyFilesMessage } from "../projects/limits.js";
import { clashesInTree, isConflictCopy } from "../projects/paths.js";
import { headOf, loadTree } from "../projects/tree.js";
import { pathIsTaken } from "../workspace-files/browse.js";
import { ancestorsOf, areaOf, isInternalPath, isReadOnlyPath } from "../workspace-files/paths.js";
import { currentEntry } from "../workspace-sync/store.js";
import { applyFileEdits } from "./file-edit-apply.js";
import type { FileEditBases } from "./file-edit-bases.js";
import { WIRE_DEFAULTS } from "./constants.js";
import type { InFlight, ToolFrameSpec } from "./gated-frame.js";
import type { SandboxTarget } from "./types.js";

/**
 * `file.edit_propose` (KOBE-462, file-editor.ts; spec FE8) on one connection: accepted only if it
 * announced `file_edits`, the run is leased here and active, and this `propose_file_edit` call
 * was allowed here with the same canonical input hash, taken once. Writes no file: the proposal is
 * recorded as the run's `file.edit_proposed` event (the web's only source for the diff), based on
 * the synced copy's current version, and answered `awaiting_user`.
 */
export interface FileEditProposeConnection {
  readonly db: KaijuDb;
  readonly target: SandboxTarget;
  readonly runMaxEvents: number;
  /** The run's byte budget (`runMaxBytes`, KOBE-943): a proposal counts against it. */
  readonly runMaxBytes: number;
  /**
   * In-flight proposals on this connection (KOBE-943): each holds up to a 1 MiB frame and its
   * event, so at most the gate's `maxInFlight` (4) at once; more are refused (`busy`).
   */
  readonly inFlight: InFlight;
  /** Base versions edit lists apply to (KOBE-879); absent: edit lists are refused. */
  readonly bases?: FileEditBases;
  readonly log: Pick<Logger, "error" | "warn">;
  send(frame: ServerToSandboxFrame): boolean;
}

export type ProposeOutcome =
  | { readonly ok: true; readonly path: string; readonly baseSha256?: string }
  | { readonly ok: false; readonly code: string; readonly message: string };

const refused = (code: string, message: string): ProposeOutcome => ({ ok: false, code, message });

/** The gate's spec for `file.edit_propose`: the allowance is taken once (`consume`). */
export function fileEditProposeSpec(
  c: FileEditProposeConnection,
): ToolFrameSpec<FileEditProposeFrame, "consume"> {
  const answerer = (frame: FileEditProposeFrame) => (outcome: ProposeOutcome) =>
    c.send(
      outcome.ok
        ? {
            v: 1,
            type: "file.edit_propose_result",
            request_id: frame.request_id,
            ok: true,
            op: "file_edit_propose",
            status: "awaiting_user",
            path: outcome.path,
            ...(outcome.baseSha256 === undefined ? {} : { base_sha256: outcome.baseSha256 }),
          }
        : {
            v: 1,
            type: "file.edit_propose_result",
            request_id: frame.request_id,
            ok: false,
            error: { code: outcome.code, message: outcome.message },
          },
    );
  return {
    capabilities: [CAPABILITY_FILE_EDITS],
    allowance: "consume",
    inFlight: c.inFlight,
    // A skill eval's sandbox (KOBE-325) never reaches the member's workspace (also denied by policy).
    beforeRun(frame) {
      if (c.target.evalThreadId === undefined) return false;
      answerer(frame)(
        refused("not_allowed", "Skill evals never propose edits to the member's files."),
      );
      return true;
    },
    refuse(frame, refusal) {
      const answer = answerer(frame);
      switch (refusal.stage) {
        case "capability":
          answer(refused("not_allowed", "This sandbox did not announce file edits."));
          return;
        case "ended":
          answer(refused("not_allowed", "The run has ended, so the edit was not proposed."));
          return;
        case "verdict": {
          const { verdict } = refusal;
          c.log.warn(
            { run_id: frame.run_id, verdict, security: true },
            "file.edit_propose refused",
          );
          answer(
            refused(
              "not_allowed",
              verdict === "input_mismatch"
                ? "The edit differs from the call that was allowed."
                : verdict === "replayed"
                  ? "This tool call was already used to propose an edit."
                  : "This tool call was not allowed for this tool.",
            ),
          );
          return;
        }
        case "busy":
          answer(
            refused("storage_failed", "Too many edits are being proposed at once. Try again."),
          );
          return;
      }
    },
    act(frame) {
      // Returned so the gate frees the in-flight slot once the proposal is answered.
      return proposeFileEdit(c.db, c.target, frame, c.runMaxEvents, c.bases, c.runMaxBytes)
        .catch((err: unknown): ProposeOutcome => {
          c.log.error({ err, run_id: frame.run_id }, "file.edit_propose failed");
          return refused("storage_failed", "The proposal could not be recorded. Try again.");
        })
        .then(answerer(frame));
    },
  };
}

/**
 * Checks the path and records the proposal. Nothing is pushed or written. Two places (KOBE-591,
 * projects-in-conversations PE2):
 * - the member's own files (outside `projects/` and `uploads/`): based on the synced copy, which
 *   the member's editor would load now; a path with no synced file is a new file (no base);
 * - files of the conversation's own project and of the shared folders attached to it
 *   (`projects/<slug>/...`; KOBE-1213, Shared Folders SV4), only while the run's owner may edit
 *   them (their role now): based on the head (`base_commit_seq`) and the file at that head
 *   (`base_sha256`, absent for a new file), within the path rules and limits. Other projects and
 *   folders, and thread uploads, stay read-only.
 *
 * KOBE-879 (html-iteration HI11): an edit list is applied here to the proposal's base, the text
 * the review compares against: the pending proposal it builds on (HI10), else the base version
 * just found. The whole result is recorded, so the event is the same as for a whole-content
 * proposal; an edit that does not match exactly once fails the call and records nothing.
 */
export async function proposeFileEdit(
  db: KaijuDb,
  target: SandboxTarget,
  frame: FileEditProposeFrame,
  runMaxEvents: number,
  bases?: FileEditBases,
  runMaxBytes: number = WIRE_DEFAULTS.runMaxBytes,
): Promise<ProposeOutcome> {
  const path = workspaceToolPath(frame.input.path);
  if (path === undefined) {
    return refused("invalid_path", "Name a file under /workspace.");
  }
  if (isInternalPath(path)) return refused("not_found", "There is no such file in the workspace.");
  const area = areaOf(path);
  if (area === "uploads" && isReadOnlyPath(path)) {
    return refused("read_only", "Thread uploads are read-only; propose a copy elsewhere instead.");
  }
  return withAppendTx(db, target.teamId, async (tx): Promise<ProposeOutcome> => {
    const based =
      area === "projects"
        ? await projectBase(tx, target, frame, path)
        : await workspaceBase(tx, target, path);
    if ("ok" in based) return based;
    const pending = await pendingProposal(tx, target, frame, path, based);
    const content = await proposedContent(tx, target, frame, path, based, pending, bases);
    if (typeof content !== "string") return content;
    if (area === "projects") {
      const problem = projectContentProblem(based, content);
      if (problem) return problem;
    }
    const payload: FileEditProposedPayload = {
      tool_call_id: frame.tool_call_id,
      proposal_id: randomUUID(),
      path,
      ...based,
      content,
      summary: frame.input.summary,
      ...(pending === undefined ? {} : { based_on_proposal_id: pending.proposal_id }),
    };
    const bytes = jsonByteLength(payload);
    if (bytes > FILE_EDIT_EVENT_PAYLOAD_MAX_BYTES) {
      return refused("too_large", "The proposed content is too large to review.");
    }
    const run = await tx.execute<{ last_seq: number }>(sql`
      SELECT last_seq FROM runs WHERE team_id = ${target.teamId} AND id = ${frame.run_id}`);
    if ((run.rows[0]?.last_seq ?? runMaxEvents) + 2 > runMaxEvents) {
      return refused("storage_failed", "This run has recorded too much to take a proposal.");
    }
    // KOBE-943: the proposal counts against the run's byte budget, as the sandbox's events do.
    const counted = await tx.execute(sql`
      UPDATE runs SET sandbox_bytes = sandbox_bytes + ${bytes}
       WHERE team_id = ${target.teamId} AND id = ${frame.run_id}
         AND sandbox_bytes + ${bytes} <= ${runMaxBytes}`);
    if (counted.rowCount !== 1) {
      return refused("storage_failed", "This run has recorded too much to take a proposal.");
    }
    await appendRunEventsInTx(tx, target.teamId, frame.run_id, [
      { type: "file.edit_proposed", payload },
    ]);
    return {
      ok: true,
      path,
      ...(based.base_sha256 === undefined ? {} : { baseSha256: based.base_sha256 }),
    };
  });
}

type Base = Pick<FileEditProposedPayload, "base_sha256" | "project_id" | "base_commit_seq">;

interface Pending {
  readonly proposal_id: string;
  readonly content: string;
}

/**
 * The content to record: the input's `content`, or its `edits` applied to the text the review
 * compares against (KOBE-879): the pending proposal this one builds on, else the base version.
 */
async function proposedContent(
  tx: KaijuTx,
  target: SandboxTarget,
  frame: FileEditProposeFrame,
  path: string,
  based: Base,
  pending: Pending | undefined,
  bases: FileEditBases | undefined,
): Promise<string | ProposeOutcome> {
  const { content, edits } = frame.input;
  const readBase = (base_sha256: string, from: FileEditBases) =>
    from.readText(
      tx,
      { teamId: target.teamId, userId: target.userId },
      { path, base_sha256, project_id: based.project_id },
    );
  if (content !== undefined) {
    // The review couldn't show what accepting removes from a file that isn't text, or is too large
    // to show whole (KOBE-1213). One that can't be read now is left to the review, which then says so.
    if (based.base_sha256 !== undefined && bases !== undefined) {
      const read = await readBase(based.base_sha256, bases);
      if (!read.ok && read.code !== "storage_failed") return refused(read.code, read.message);
    }
    return content;
  }
  if (edits === undefined) return refused("not_allowed", "Send content or edits.");
  let baseText: string;
  if (pending !== undefined) {
    baseText = pending.content;
  } else if (based.base_sha256 === undefined) {
    return refused(
      "not_found",
      "There is no such file to edit; propose a new file with its whole content instead.",
    );
  } else if (bases === undefined) {
    return refused("storage_failed", "Edits can't be applied here; send the whole content.");
  } else {
    const read = await readBase(based.base_sha256, bases);
    if (!read.ok) return refused(read.code, read.message);
    baseText = read.text;
  }
  const applied = applyFileEdits(baseText, edits);
  if (!applied.ok) return refused("edit_failed", applied.message);
  if (applied.content === baseText) {
    return refused("not_allowed", "The edits leave the file unchanged; nothing was proposed.");
  }
  if (utf8ByteLength(applied.content) > FILE_EDIT_CONTENT_MAX_BYTES) {
    return refused(
      "too_large",
      `The edited file would be larger than ${FILE_EDIT_CONTENT_MAX_BYTES} bytes, more than a proposal may hold.`,
    );
  }
  return applied.content;
}

/**
 * KOBE-878 (html-iteration HI10): the pending proposal this one builds on, if any. Decided here
 * from the conversation's own events, never from the model's input: the newest earlier proposal
 * to the same path in a run of the run's own conversation (owned by the run's member), counted
 * only while it has the same base (the same file version, or still no file, and the same project),
 * i.e. the file has not changed since it was proposed, so it was not committed. A proposal of any
 * other conversation is never a base.
 */
async function pendingProposal(
  tx: KaijuTx,
  target: SandboxTarget,
  frame: FileEditProposeFrame,
  path: string,
  based: Base,
): Promise<Pending | undefined> {
  const res = await tx.execute<{ payload: unknown }>(sql`
    SELECT e.payload FROM runs cur
      JOIN threads t ON t.team_id = cur.team_id AND t.id = cur.thread_id
      JOIN runs r ON r.team_id = t.team_id AND r.thread_id = t.id
      JOIN run_events e ON e.team_id = r.team_id AND e.run_id = r.id
     WHERE cur.team_id = ${target.teamId} AND cur.id = ${frame.run_id}
       AND cur.thread_id = ${frame.thread_id}
       AND t.team_id = ${target.teamId} AND t.owner_user_id = ${target.userId}
       AND r.team_id = ${target.teamId} AND e.team_id = ${target.teamId}
       AND e.type = 'file.edit_proposed' AND e.payload->>'path' = ${path}
     ORDER BY e.created_at DESC, e.seq DESC
     LIMIT 1`);
  const parsed = fileEditProposedPayloadSchema.safeParse(res.rows[0]?.payload);
  if (!parsed.success) return undefined;
  const prior = parsed.data;
  return prior.proposal_id !== undefined &&
    prior.base_sha256 === based.base_sha256 &&
    prior.project_id === based.project_id
    ? { proposal_id: prior.proposal_id, content: prior.content }
    : undefined;
}

/** No names: a folder's name is other members' text (SE2). */
const PLACE_REFUSED: Readonly<Record<Exclude<PlaceRefusal, "review_mode">, ProposeOutcome>> = {
  run_ended: refused("not_allowed", "The run has ended, so the edit was not proposed."),
  not_attached: refused(
    "read_only",
    "Only files of this conversation's project and of the shared folders attached to it can be proposed; everything else under /workspace/projects is read-only.",
  ),
  archived: refused("read_only", "It is archived; its files stay as they are."),
  read_only: refused("read_only", "The user can only read it, so you can't change it either."),
};

/** My files: the synced copy, or a new file where nothing (no file, no folder) is. */
async function workspaceBase(
  tx: KaijuTx,
  target: SandboxTarget,
  path: string,
): Promise<Base | ProposeOutcome> {
  const owner = { teamId: target.teamId, userId: target.userId };
  const entry = await currentEntry(tx, owner, path);
  if (entry && !entry.deleted && entry.sha256 !== undefined) return { base_sha256: entry.sha256 };
  if (await pathIsTaken(tx, owner, path, ancestorsOf(path))) {
    return refused("invalid_path", "That path is a folder or lies inside a file; name a file.");
  }
  return {};
}

/**
 * A file of an attached shared folder or of the conversation's project: the place and the member's
 * right to edit it now (`agentPlace`), and the head.
 */
async function projectBase(
  tx: KaijuTx,
  target: SandboxTarget,
  frame: FileEditProposeFrame,
  path: string,
): Promise<Base | ProposeOutcome> {
  const parts = path.split("/");
  const slug = parts[1];
  const rel = parts.slice(2).join("/");
  if (slug === undefined || rel === "") return PLACE_REFUSED.not_attached;
  const owner = { teamId: target.teamId, userId: target.userId };
  const found = await agentPlace(
    tx,
    { owner, threadId: frame.thread_id, runId: frame.run_id },
    slug,
  );
  let projectId: string | undefined;
  if (found.ok) projectId = found.place.id;
  // Only the conversation's own project can review changes, and a proposal is one way to do that.
  else if (found.refusal === "review_mode") {
    projectId = await projectOf(tx, target.teamId, frame.thread_id);
  } else return PLACE_REFUSED[found.refusal];
  const access = projectId === undefined ? undefined : await loadAccess(tx, owner, projectId);
  if (projectId === undefined || !access) return PLACE_REFUSED.not_attached;
  const head = await headOf(tx, target.teamId, projectId);
  const tree = await loadTree(tx, target.teamId, head?.id ?? null);
  const current = tree.get(rel);
  const base = { project_id: projectId, base_commit_seq: head?.seq ?? 0 };
  if (current) return { ...base, base_sha256: current.sha256 };
  if (isConflictCopy(rel) || clashesInTree(tree, rel)) {
    return refused("invalid_path", "No file can have that name there.");
  }
  const { kind } = access.project;
  if (tree.size >= projectFilesMax(kind)) {
    return refused("project_full", tooManyFilesMessage(kind, rel));
  }
  return base;
}

async function projectOf(tx: KaijuTx, teamId: string, threadId: string) {
  const res = await tx.execute<{ project_id: string | null }>(sql`
    SELECT project_id FROM threads WHERE team_id = ${teamId} AND id = ${threadId}`);
  return res.rows[0]?.project_id ?? undefined;
}

/** A project file's content checks (PE2): a change, and a new file within the file size limit. */
function projectContentProblem(based: Base, content: string): ProposeOutcome | undefined {
  if (based.base_sha256 !== undefined) {
    return based.base_sha256 === sha256Of(content)
      ? refused("not_allowed", "The proposed content is the file's current content.")
      : undefined;
  }
  return Buffer.byteLength(content) > PROJECT_FILE_MAX_BYTES
    ? refused("too_large", "The proposed content is larger than a project file may be.")
    : undefined;
}

const sha256Of = (content: string): string =>
  createHash("sha256").update(content, "utf8").digest("hex");
