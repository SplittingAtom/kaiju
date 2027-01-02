import {
  APPROVAL_TTL_MS,
  CAPABILITY_SHARED_FILE_TOOLS,
  PROJECT_WORKSPACE_DIR,
  SAVE_SHARED_FILES_TOOL,
  type DeleteSharedFilesApproval,
  type PolicyDecision,
  type ProjectSaveChange,
  type SavePlace,
  type SaveSharedFilesApproval,
  type SharedFilesOutcome,
  type SharedFilesPlace,
} from "@kaiju/protocol";
import type { ServerToSandboxFrame, SharedFilesFrame } from "@kaiju/protocol/sandbox-wire";
import {
  consumeApproval,
  noPromptCode,
  recordDeniedWrite,
  type CallRef,
} from "../approvals/server-write.js";
import { admitOperation, OPERATION_LIMITS } from "../operation-limits.js";
import { appliedUserRule, recordRuleApplied } from "../policy/rule-applied.js";
import {
  agentPlace,
  findAgentPlace,
  type AgentRun,
  type PlaceRefusal,
} from "../projects/agent-places.js";
import {
  fileTooLargeMessage,
  markedFolderFullMessage,
  maxFileBytesOf,
  tooManyFilesMessage,
} from "../projects/limits.js";
import type { ProjectMounts } from "../projects/mounts.js";
import { PROJECT_WRITE_BLOCK_MESSAGES } from "../projects/repo-state.js";
import {
  previewSave,
  saveDirectly,
  SaveStopped,
  type PlannedWrite,
  type SaveRequest,
  type SaveResult,
} from "../projects/save.js";
import type { SaveAllowedBy } from "../projects/tree.js";
import { workspaceRelative } from "../thread-file-links/paths.js";
import type { InFlight, ToolFrameSpec } from "./gated-frame.js";
import type { ProjectCommitDeps } from "./project-commit.js";
import type { SandboxTarget } from "./types.js";

/**
 * `shared_files.change` (KOBE-1211, Shared Folders SV4, AP1, AP5): the agent's `save_shared_files`
 * and `delete_shared_files`. The policy check let the call through without asking
 * (`SERVER_APPROVED_TOOLS`); everything is decided here, from the database:
 *  1. the run is the member's and active, and may ask a person; if not, the skip is recorded;
 *  2. the place: attached to this conversation, or its own project, and the member may edit it;
 *  3. a dry run of the save: what can't be saved is refused before anyone is asked;
 *  4. the policy, for exactly that place (KOBE-1212): a deny stops here. A save is allowed without
 *     asking by the member's remembered approval for this folder, or in Auto mode by a Workspace
 *     allow rule (never in a scheduled run); deleting and moving always ask;
 *  5. otherwise the approval, over the input the server built: the place, and each file with the
 *     hash of its new content and of the version it replaces. The sandbox waits for the decision;
 *  6. the policy again: a deny rule added meanwhile stops an approved call, and a rule that allowed
 *     the save must still be there. Its use is recorded (`recordRuleApplied`);
 *  7. the save (`saveDirectly`), pinned to the hashes of step 3, asked or not. Inside its
 *     transactions the place is looked up again and what is about to be written is compared with
 *     what was approved. The policy is asked once more between copying the contents and the
 *     transaction that writes the version, whose audit row names what allowed it.
 *
 * So a file that changed in My files while the card was open is refused, never saved.
 * Exactly one `shared_files.result` per frame.
 */
export interface SharedFilesConnection {
  readonly deps: Omit<ProjectCommitDeps, "repo">;
  readonly target: SandboxTarget;
  readonly connectionId: string;
  /** The policy's decision on this frame's call at `place`, as of now (`decideServerCall`). */
  readonly decide: (frame: SharedFilesFrame, place: SavePlace) => Promise<PolicyDecision>;
  /** Brings the member's own copy in line before the agent is answered. */
  readonly mounts: Pick<ProjectMounts, "reconcileUser"> | undefined;
  readonly inFlight: InFlight;
  /** Aborts when the connection closes. */
  readonly signal: AbortSignal;
  /** Aborts when the script that made the call ended (KOBE-1076); undefined outside a script. */
  readonly scriptSignal: (runId: string, toolCallId: string) => AbortSignal | undefined;
  send(frame: ServerToSandboxFrame): boolean;
}

type Reply =
  | { readonly ok: true; readonly outcome: SharedFilesOutcome }
  | { readonly ok: false; readonly code: string; readonly message: string };
const failed = (code: string, message: string): Reply => ({ ok: false, code, message });

const NOTHING = "Nothing was changed.";
/** How long the member's own copy may wait for a busy workspace before the agent is answered. */
const MOUNT_LOCK_TIMEOUT = "2500ms";

const PLACE_MESSAGES: Readonly<Record<PlaceRefusal, string>> = {
  run_ended: "The run has ended.",
  not_attached:
    "No shared folder at that path is attached to this conversation. The attached folders are listed in your instructions; only the user can attach another one.",
  archived: "It is archived, so its files can't change.",
  read_only: "The user can only read it, so you can't change it either.",
  review_mode:
    "This project reviews changes: edit its checkout and call commit_project instead of saving directly.",
};
const placeRefused = (refusal: PlaceRefusal): Reply =>
  failed(refusal, `${PLACE_MESSAGES[refusal]} ${NOTHING}`);

const quoted = (path: string | undefined) => (path === undefined ? "A file" : JSON.stringify(path));
const NAMED_MAX = 10;

/** File names are other members' text: always as JSON strings (SE2). */
function conflictReply(r: Extract<SaveResult, { status: "conflict" }>): Reply {
  const lines = r.conflicts.slice(0, NAMED_MAX).map((c) => {
    const at = quoted(c.path);
    switch (c.reason) {
      case "changed":
        return `${at} is not the version you named in base_sha256`;
      case "deleted":
        return c.moved_to === undefined
          ? `${at} is no longer there`
          : `${at} was moved to ${quoted(c.moved_to)}`;
      case "name_taken":
        return `${at} already exists and you named no version of it`;
      case "path_clash":
        return `${at} can't be next to ${quoted(c.clash)}`;
    }
  });
  const more = r.conflicts.length - lines.length;
  const message =
    `${NOTHING} ${lines.join("; ")}${more > 0 ? `; and ${more} more` : ""}. ` +
    "Read those files again in the shared folder, merge your changes into what is there now, and call again with the new sha256sum as base_sha256.";
  return message.length <= 2000
    ? failed("changed", message)
    : failed(
        "changed",
        `${NOTHING} ${r.conflicts.length} of the files are not the versions you named. Read them again in the shared folder, merge, and call again with the new sha256sum as base_sha256.`,
      );
}

function refusedReply(r: Extract<SaveResult, { status: "refused" }>, maxFileBytes: number): Reply {
  const at = quoted(r.path);
  const no = (code: string, message: string) => failed(code, `${message} ${NOTHING}`);
  switch (r.error) {
    case "not_found":
      return placeRefused("not_attached");
    case "forbidden":
      return placeRefused("read_only");
    case "archived":
      return placeRefused("archived");
    case "checkout_required":
      return placeRefused("review_mode");
    case "repo":
    case "converting":
      return no("not_allowed", PROJECT_WRITE_BLOCK_MESSAGES[r.error]);
    case "invalid_changes":
      return no("invalid_files", `${at} is named twice, or moved to where it is.`);
    case "invalid_path":
      return no("invalid_path", `${at} can't be used: the path is too long.`);
    case "conflict_file":
      return no("conflict_file", `${at} has the name of a conflict copy: use another name.`);
    case "file_too_large":
      return no("too_large", `${at}: ${fileTooLargeMessage(maxFileBytes)}`);
    case "too_many_files":
      return no("too_many_files", tooManyFilesMessage(r.kind ?? "project"));
    case "marked_folder_full":
      return failed("folder_full", markedFolderFullMessage(r.limitBytes ?? 0));
    case "source_missing":
    case "upload_missing":
      return no("source_missing", `${at} is not in My files. Write it under /workspace first.`);
    case "source_changed":
      return no(
        "source_changed",
        `${at} changed in My files after the approval was asked for. Call again so the user can approve the new contents.`,
      );
    case "quota_exceeded":
      return no(
        "quota_exceeded",
        r.limit === "objects"
          ? "This would pass the Workspace's object budget."
          : "This would pass the Workspace's storage quota.",
      );
    case "legal_hold":
      return no("not_allowed", "The Workspace is under a legal hold.");
    case "storage_failed":
      return no("storage_failed", "The files could not be stored. Try again.");
    case "busy":
      return no("busy", "Others are saving there at the same time. Try again.");
  }
}

function replyOf(r: SaveResult, maxFileBytes: number, files: number): Reply {
  switch (r.status) {
    case "saved":
      return { ok: true, outcome: { status: "saved", seq: r.seq, files } };
    case "unchanged":
      return { ok: true, outcome: { status: "unchanged" } };
    case "conflict":
      return conflictReply(r);
    case "refused":
      return refusedReply(r, maxFileBytes);
  }
}

/** The call's changes as the sandbox named them, or why a file can't be taken from there. */
function changesOf(frame: SharedFilesFrame): ProjectSaveChange[] | Reply {
  if (frame.tool !== SAVE_SHARED_FILES_TOOL) {
    return frame.input.files.map(({ path, base_sha256, move_to }) =>
      move_to === undefined
        ? { op: "delete", path, base_sha256 }
        : { op: "move", path, base_sha256, to: move_to },
    );
  }
  const changes: ProjectSaveChange[] = [];
  for (const { path, from, base_sha256 } of frame.input.files) {
    const source = workspaceRelative(from);
    if (source === undefined || source.startsWith(`${PROJECT_WORKSPACE_DIR}/`)) {
      return failed(
        "invalid_source",
        `${quoted(from)} is not one of the user's own files. Copy it to a folder under /workspace outside /workspace/${PROJECT_WORKSPACE_DIR} first. ${NOTHING}`,
      );
    }
    changes.push({
      op: "put",
      path,
      base_sha256: base_sha256 ?? null,
      content: { from: "workspace_file", path: source },
    });
  }
  return changes;
}

interface Asked {
  readonly input: SaveSharedFilesApproval | DeleteSharedFilesApproval;
  /** The same changes, each `put` pinned to the approved content. */
  readonly changes: readonly ProjectSaveChange[];
}

/** What the member is asked, from the dry run. Files that already hold the content are left out. */
function approvalOf(
  changes: readonly ProjectSaveChange[],
  message: string,
  place: SharedFilesPlace,
  preview: { readonly headSeq: number; readonly written: readonly PlannedWrite[] },
): Asked {
  const shape = { place, base_seq: preview.headSeq, message };
  const writes = new Map(preview.written.map((w) => [w.path, w]));
  const saves: SaveSharedFilesApproval["files"] = [];
  const pinned: ProjectSaveChange[] = [];
  const removes: DeleteSharedFilesApproval["files"] = [];
  for (const c of changes) {
    if (c.op === "delete" || c.op === "move") {
      const move_to = c.op === "move" ? c.to : null;
      removes.push({ path: c.path, base_sha256: c.base_sha256, move_to });
      pinned.push(c);
    } else if (c.op === "put" && c.content.from === "workspace_file") {
      const w = writes.get(c.path);
      if (w === undefined) continue;
      saves.push({
        path: c.path,
        from: c.content.path,
        sha256: w.sha256,
        size_bytes: w.size,
        executable: w.executable,
        base_sha256: c.base_sha256,
      });
      pinned.push({ ...c, content: { ...c.content, sha256: w.sha256 } });
    }
  }
  return saves.length > 0
    ? { input: { ...shape, files: saves }, changes: pinned }
    : { input: { ...shape, files: removes }, changes: pinned };
}

const same = (a: PlannedWrite, b: PlannedWrite | undefined) =>
  a.sha256 === b?.sha256 && a.size === b.size && a.executable === b.executable;

const riskOf = (tool: SharedFilesFrame["tool"]) =>
  tool === SAVE_SHARED_FILES_TOOL ? "write" : "destructive";

/** The card's decision: what the tool does, then what the policy says about it. */
function approvalDecision(
  tool: SharedFilesFrame["tool"],
  policy: PolicyDecision,
): Extract<PolicyDecision, { effect: "require_approval" }> {
  const risk = riskOf(tool);
  const code = risk === "destructive" ? "risk_destructive" : "risk_write";
  const always = risk === "destructive" ? ", so it asks every time" : "";
  const message = `${tool} changes files that other people use${always}.`;
  return {
    effect: "require_approval",
    // The broker sets the real expiry (1 h, D29).
    expires_at: new Date(Date.now() + APPROVAL_TTL_MS).toISOString(),
    risk,
    reasons: [
      { code, stage: "risk_class", message },
      ...policy.reasons.filter((r) => r.code !== code),
    ],
  };
}

/** Exactly one `shared_files.result` for the frame. */
function answer(c: SharedFilesConnection, frame: SharedFilesFrame, reply: Reply): void {
  const head = { v: 1, type: "shared_files.result", request_id: frame.request_id } as const;
  c.send(
    reply.ok
      ? { ...head, ok: true, op: "shared_files", outcome: reply.outcome }
      : {
          ...head,
          ok: false,
          error: { code: reply.code, message: reply.message.slice(0, 2000) },
        },
  );
}

/** The gate's spec: an allowed call acts at most once. */
export function sharedFilesSpec(
  c: SharedFilesConnection,
): ToolFrameSpec<SharedFilesFrame, "consume"> {
  return {
    capabilities: [CAPABILITY_SHARED_FILE_TOOLS],
    allowance: "consume",
    inFlight: c.inFlight,
    refuse(frame, refusal) {
      switch (refusal.stage) {
        case "capability":
          answer(c, frame, failed("not_allowed", "This sandbox did not announce these tools."));
          return;
        case "ended":
          answer(c, frame, failed("not_allowed", `${PLACE_MESSAGES.run_ended} ${NOTHING}`));
          return;
        case "busy":
          answer(
            c,
            frame,
            failed(
              "too_many_waiting",
              `Too many changes to shared files already wait for the user's approval, maybe in another conversation. Do not try again now: tell the user to answer those cards first. ${NOTHING}`,
            ),
          );
          return;
        case "verdict": {
          const { verdict } = refusal;
          c.deps.log.warn(
            { run_id: frame.run_id, verdict, security: true },
            "shared_files.change refused",
          );
          const why =
            verdict === "input_mismatch"
              ? "The files differ from the call that was allowed."
              : verdict === "replayed"
                ? "This tool call was already used; make a new call."
                : "This tool call was not allowed for this tool.";
          answer(c, frame, failed("not_allowed", `${why} ${NOTHING}`));
        }
      }
    },
    act: (frame) =>
      run(c, frame)
        .catch((err: unknown): Reply => {
          c.deps.log.error({ err, run_id: frame.run_id }, "shared_files.change failed");
          return failed("storage_failed", "The change could not be saved. Try again.");
        })
        .then((reply) => {
          answer(c, frame, reply);
        }),
  };
}

/**
 * The rule that lets this save run without asking, its use recorded as for every other tool: a
 * remembered approval by `recordRuleApplied`, which refuses one that was just revoked. Undefined:
 * no rule allows it any more.
 */
async function appliedRule(
  deps: SharedFilesConnection["deps"],
  call: CallRef,
  tool: string,
  decision: PolicyDecision,
): Promise<SaveAllowedBy | undefined> {
  if (decision.effect !== "allow") return undefined;
  const own = appliedUserRule(decision)?.rule_id;
  if (own !== undefined) {
    const recorded = await recordRuleApplied(deps.commit.db, {
      ...call,
      tool,
      ruleId: own,
      enforcementPoint: "sandbox",
      runMaxEvents: deps.runMaxEvents,
      announce: true,
    });
    return recorded ? { ruleId: own, ruleScope: "user" } : undefined;
  }
  const team = decision.reasons.find((r) => r.code === "team_allow_rule")?.rule_id;
  return team === undefined ? undefined : { ruleId: team, ruleScope: "team" };
}

const noLongerAllowed = (): Reply =>
  failed(
    "not_allowed",
    `Saving here without asking was turned off meanwhile. ${NOTHING} Call again, so the user is asked.`,
  );

async function run(c: SharedFilesConnection, frame: SharedFilesFrame): Promise<Reply> {
  const { deps } = c;
  const { db, limits } = deps.commit;
  const { teamId, userId } = c.target;
  const { tool, input, run_id: runId, thread_id: threadId, tool_call_id: toolCallId } = frame;
  const owner = { teamId, userId };
  const call = { teamId, userId, runId, toolCallId };
  const agent: AgentRun = { owner, threadId, runId };

  const noPrompt = await noPromptCode(db, call, tool === SAVE_SHARED_FILES_TOOL);
  // A Workspace's allow rule may let an Auto mode run save; nothing lets a schedule, or a delete.
  const mayBeListed = tool === SAVE_SHARED_FILES_TOOL && noPrompt === "mode_auto_not_allowlisted";
  if (noPrompt && !mayBeListed) {
    await recordDeniedWrite(db, deps.log, call, tool, deps.runMaxEvents, noPrompt, riskOf(tool));
    return failed("not_allowed", `This run does not wait for approvals. ${NOTHING}`);
  }
  const limit = OPERATION_LIMITS.agentSharedFiles;
  if (!(await admitOperation(db, limit, userId)).allowed) {
    return failed("rate_limited", `${limit.message} ${NOTHING}`);
  }
  const slug = input.folder.slice(input.folder.lastIndexOf("/") + 1);
  const found = await findAgentPlace(db, agent, slug);
  if (!found.ok) return placeRefused(found.refusal);
  const { place } = found;
  const named = changesOf(frame);
  if (!Array.isArray(named)) return named;
  const target: SavePlace = { kind: place.kind, id: place.id };
  const deniedBy = async (decision: PolicyDecision): Promise<Reply> => {
    const [reason] = decision.reasons;
    if (reason) {
      await recordDeniedWrite(db, deps.log, call, tool, deps.runMaxEvents, reason, riskOf(tool));
    }
    return failed("not_allowed", `${reason?.message ?? "Denied by policy."} ${NOTHING}`);
  };
  const decision = await c.decide(frame, target);
  if (decision.effect === "deny") return deniedBy(decision);

  const maxFileBytes = maxFileBytesOf(limits);
  /** The agent reads the newest version next, so its copy is brought in line first. */
  const refreshed = async (result: SaveResult, files = 0): Promise<Reply> => {
    if (result.status === "saved" || result.status === "conflict") {
      await c.mounts?.reconcileUser(teamId, userId, { lockTimeout: MOUNT_LOCK_TIMEOUT });
    }
    return replyOf(result, maxFileBytes, files);
  };
  const base = { owner, projectId: place.id, message: input.message };
  const preview = await previewSave(deps.commit, { ...base, changes: named });
  if (preview.status !== "changes") return refreshed(preview);
  const asked = approvalOf(named, input.message, place, preview);

  const script = c.scriptSignal(runId, toolCallId);
  const signal = script === undefined ? c.signal : AbortSignal.any([c.signal, script]);
  let approvalId: string | undefined;
  if (decision.effect !== "allow" || tool !== SAVE_SHARED_FILES_TOOL) {
    // The sandbox's call waits for the decision: the agent needs the result.
    const outcome = await deps.approvals.request(
      {
        ...call,
        connectionId: c.connectionId,
        threadId,
        tool,
        input: asked.input,
        decision: approvalDecision(tool, decision),
        signal,
      },
      () => undefined,
    );
    if (outcome.decision === "deny") return failed("not_allowed", outcome.message);
    approvalId = await consumeApproval(deps.verifier, call, tool, asked.input);
    if (approvalId === undefined) {
      return failed("not_allowed", `This change was not approved. ${NOTHING}`);
    }
  }
  if (signal.aborted) return failed("not_allowed", `Nothing waits for this call. ${NOTHING}`);
  const last = await c.decide(frame, target);
  if (last.effect === "deny") return deniedBy(last);
  const allowedBy =
    approvalId === undefined ? await appliedRule(deps, call, tool, last) : { approvalId };
  if (allowedBy === undefined) return noLongerAllowed();

  const approved = new Map(preview.written.map((w) => [w.path, w]));
  let stopped: Reply | undefined;
  const check: SaveRequest["check"] = async (tx, written) => {
    const now = await agentPlace(tx, agent, slug);
    if (!now.ok || now.place.id !== place.id) {
      stopped = placeRefused(now.ok ? "not_attached" : now.refusal);
      throw new SaveStopped();
    }
    const other = written.find((w) => !same(w, approved.get(w.path)));
    if (other !== undefined) {
      stopped = refusedReply(
        { status: "refused", error: "source_changed", path: other.path },
        maxFileBytes,
      );
      throw new SaveStopped();
    }
  };
  // Asked again once the contents are stored, which can take a while: right before the version.
  const beforeWrite = async () => {
    const now = await c.decide(frame, target);
    if (now.effect === "deny") {
      stopped = await deniedBy(now);
      throw new SaveStopped();
    }
    const ruleId = "ruleId" in allowedBy ? allowedBy.ruleId : undefined;
    const holds = now.effect === "allow" && now.reasons.some((r) => r.rule_id === ruleId);
    if (ruleId !== undefined && !holds) {
      stopped = noLongerAllowed();
      throw new SaveStopped();
    }
  };
  try {
    const result = await saveDirectly(deps.commit, {
      ...base,
      changes: asked.changes,
      author: { userId, kind: "agent", threadId, runId, allowedBy },
      check,
      beforeWrite,
    });
    if (result.status !== "saved") {
      deps.log.warn({ run_id: runId, status: result.status }, "allowed save not written");
    }
    return await refreshed(result, asked.changes.length);
  } catch (err) {
    if (err instanceof SaveStopped && stopped !== undefined) return stopped;
    throw err;
  }
}
