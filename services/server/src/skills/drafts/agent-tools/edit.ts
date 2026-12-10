import type { EditSkillDraftInput, SkillDraftFileChange } from "@kaiju/protocol";
import { SKILL_NAME_PATTERN } from "@kaiju/protocol";
import { withTeam, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../../audit/record.js";
import { runWithAuditContext } from "../../../audit/context.js";
import { teamRoleAllows } from "../../../authz/permissions.js";
import { hitRateLimit } from "../../../rate-limit.js";
import { SKILL_MD_PATH } from "../files.js";
import { agentTurnActive } from "../queued-edits.js";
import {
  bumpRevision,
  fileInfos,
  markAgentSave,
  putFile,
  readAllFiles,
  removeFile,
  type DraftRecord,
} from "../records.js";
import { ensureBaseline, recordTurnRevision } from "../revisions.js";
import {
  createDraft,
  isSyncNameClash,
  lockedDraft,
  manifestOf,
  nameOf,
  renameTo,
  startFilesProblem,
  type DraftContext,
  type DraftFailure,
} from "../service.js";
import { markToldInTx } from "./changes.js";
import { draftSummary } from "./read.js";
import { fitResult, refused, type AgentToolOutcome, type AgentToolTarget } from "./run-context.js";

/** Agent edits per member across drafts: generous (a turn may make many), bounded. */
export const AGENT_EDIT_RATE = { windowMs: 10 * 60_000, max: 300 } as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** A change that can't be applied: what the model is told. */
class ChangeError extends Error {
  constructor(
    readonly code: "invalid_input" | "patch_failed",
    message: string,
  ) {
    super(message);
  }
}

function count(text: string, part: string): number {
  let n = 0;
  for (let i = text.indexOf(part); i !== -1; i = text.indexOf(part, i + part.length)) n += 1;
  return n;
}

/** `files` with `changes` applied (a new map), or a {@link ChangeError}. */
export function applyChanges(
  files: ReadonlyMap<string, Uint8Array>,
  changes: readonly SkillDraftFileChange[],
): Map<string, Uint8Array> {
  const next = new Map(files);
  for (const c of changes) {
    const exists = next.has(c.path);
    switch (c.op) {
      case "create":
        if (exists)
          throw new ChangeError("invalid_input", `${c.path} exists; use replace or patch.`);
        next.set(c.path, encoder.encode(c.content));
        break;
      case "replace":
        if (!exists)
          throw new ChangeError("invalid_input", `${c.path} does not exist; use create.`);
        next.set(c.path, encoder.encode(c.content));
        break;
      case "delete":
        if (!exists) throw new ChangeError("invalid_input", `${c.path} does not exist.`);
        next.delete(c.path);
        break;
      case "patch": {
        const bytes = next.get(c.path);
        if (!bytes) throw new ChangeError("invalid_input", `${c.path} does not exist; use create.`);
        let text: string;
        try {
          text = decoder.decode(bytes);
        } catch {
          throw new ChangeError("invalid_input", `${c.path} is not a text file.`);
        }
        for (const [i, e] of c.edits.entries()) {
          const found = count(text, e.old_text);
          if (found !== 1)
            throw new ChangeError(
              "patch_failed",
              `${c.path}: edit ${i + 1}'s old_text occurs ${found} times; it must occur exactly once. Read the file again and make old_text unique.`,
            );
          text = text.replace(e.old_text, () => e.new_text);
        }
        next.set(c.path, encoder.encode(text));
        break;
      }
    }
  }
  return next;
}

/** What changed between two file sets: written content and deleted paths. */
function delta(before: ReadonlyMap<string, Uint8Array>, after: ReadonlyMap<string, Uint8Array>) {
  const written = new Map<string, Uint8Array>();
  for (const [path, bytes] of after) {
    const was = before.get(path);
    if (!was || Buffer.compare(Buffer.from(was), Buffer.from(bytes)) !== 0)
      written.set(path, bytes);
  }
  const deleted = [...before.keys()].filter((p) => !after.has(p));
  return { written, deleted };
}

const defaultSummary = (written: number, deleted: number) =>
  `Agent changed ${written + deleted} file${written + deleted === 1 ? "" : "s"}`;

function failureOutcome(failure: DraftFailure): AgentToolOutcome {
  switch (failure.error) {
    case "not_found":
      return refused("not_found", "No draft with that id that you may edit.");
    case "forbidden":
      return refused("forbidden", failure.message);
    case "invalid_path":
      return refused("invalid_path", failure.message);
    case "too_many_files":
      return refused("too_many_files", "A skill may hold at most 200 files.");
    case "draft_too_large":
    case "file_too_large":
      return refused("too_large", failure.message);
    case "draft_limit":
      return refused(
        "draft_limit",
        "The member has as many drafts as allowed; they can delete one in the Workbench.",
      );
    case "name_taken":
      return refused("invalid_skill", failure.message);
    case "agent_turn":
      return refused(
        "agent_turn",
        "Another conversation's agent is changing this draft now; try again after its turn.",
      );
    case "stale_revision":
    case "nothing_to_undo":
    case "no_such_revision":
      return refused("not_allowed", "That draft can't be changed now.");
  }
}

/** The current files of a draft whose revision moved on: the model re-applies its change. */
async function staleAnswer(
  tx: KaijuTx,
  draft: DraftRecord,
  changes: readonly SkillDraftFileChange[],
): Promise<AgentToolOutcome> {
  const all = await readAllFiles(tx, draft.teamId, draft.id);
  const texts: Record<string, string> = {};
  for (const c of changes) {
    const bytes = all.get(c.path);
    if (!bytes) continue;
    try {
      texts[c.path] = decoder.decode(bytes);
    } catch {
      // binary: listed only
    }
  }
  const files = await fileInfos(tx, draft.teamId, draft.id);
  return {
    ok: true,
    result: fitResult(
      {
        applied: false,
        status: "stale_revision",
        ...draftSummary(draft),
        files: files.map((f) => ({ path: f.path, size: f.size, kind: f.kind })),
        note: `Nothing was changed: the draft is at rev ${draft.rev} now (someone changed it since you read it). Below are the current files you tried to change; re-apply your change to them with rev ${draft.rev}.`,
      },
      texts,
    ),
  };
}

/** A new draft from this conversation: its first files, named by SKILL.md's frontmatter. */
async function createForAgent(
  ctx: DraftContext,
  t: AgentToolTarget,
  input: EditSkillDraftInput,
): Promise<AgentToolOutcome> {
  if (!teamRoleAllows(ctx.viewer.role, "team.personal.create"))
    return refused("forbidden", "The member's team role doesn't allow skill drafts.");
  if (input.changes.some((c) => c.op !== "create"))
    return refused("invalid_input", "A new draft starts with create changes only.");
  let files: Map<string, Uint8Array>;
  try {
    files = applyChanges(new Map(), input.changes);
  } catch (err) {
    if (err instanceof ChangeError) return refused(err.code, err.message);
    throw err;
  }
  const md = files.get(SKILL_MD_PATH);
  const name = md ? nameOf(md) : undefined;
  if (!md || !name || !SKILL_NAME_PATTERN.test(name))
    return refused(
      "invalid_skill",
      "A new draft needs a SKILL.md whose frontmatter has a name (lowercase letters, digits and hyphens) and a description.",
    );
  const toolCall = { runId: t.runId, toolCallId: t.toolCallId };
  let created;
  try {
    created = await createDraft(ctx, {
      name,
      startedFrom: "thread",
      files,
      fromThreadId: t.threadId,
      via: "tool",
      toolCall,
    });
  } catch (err) {
    if (!isSyncNameClash(err)) throw err;
    return refused(
      "invalid_skill",
      `This conversation already has a draft named ${name}: call read_skill_draft without draft_id for its id, then edit it.`,
    );
  }
  if (!created.ok) return failureOutcome(created);
  const { draft } = created;
  await withTeam(ctx.db, ctx.teamId, (tx) =>
    markToldInTx(tx, ctx.teamId, draft.id, t.threadId, draft.rev),
  );
  return {
    ok: true,
    result: {
      applied: true,
      created: true,
      ...draftSummary(draft),
      changed: [...files.keys()].sort(),
      next: "The draft is saved privately for the member; their skill builder can open it now. Keep editing it with this draft_id and rev.",
    },
  };
}

async function editExisting(
  ctx: DraftContext,
  t: AgentToolTarget,
  draftId: string,
  input: EditSkillDraftInput,
): Promise<AgentToolOutcome> {
  return withTeam(ctx.db, ctx.teamId, async (tx) => {
    const draft = await lockedDraft(tx, ctx, draftId);
    if (!draft) return failureOutcome({ error: "not_found" });
    // Not prompted (SB-D2) because the draft is the member's own: a teammate's shared draft is
    // co-edited in the builder, never by the agent unasked (KOBE-962 review M1).
    if (draft.ownerUserId !== ctx.viewer.userId)
      return refused(
        "forbidden",
        "This draft belongs to a teammate: change it in the skill builder, not with the agent.",
      );
    // Another run's turn holds it (another conversation of the member, or a co-editor's agent).
    if (
      draft.agentRunId !== null &&
      draft.agentRunId !== t.runId &&
      (await agentTurnActive(tx, draft))
    )
      return failureOutcome({ error: "agent_turn" });
    if (draft.rev !== input.rev) return staleAnswer(tx, draft, input.changes);
    const before = await readAllFiles(tx, ctx.teamId, draft.id);
    let after: Map<string, Uint8Array>;
    try {
      after = applyChanges(before, input.changes);
    } catch (err) {
      if (err instanceof ChangeError) return refused(err.code, err.message);
      throw err;
    }
    const problem = startFilesProblem(after);
    if (problem) return failureOutcome(problem);
    const { written, deleted } = delta(before, after);
    if (written.size === 0 && deleted.length === 0)
      return {
        ok: true,
        result: {
          applied: true,
          unchanged: true,
          ...draftSummary(draft),
          note: "Nothing changed.",
        },
      };
    await ensureBaseline(tx, draft);
    for (const path of deleted) await removeFile(tx, ctx.teamId, draft.id, path);
    for (const [path, bytes] of written)
      await putFile(tx, ctx.teamId, draft.id, path, bytes, ctx.viewer.userId);
    const name = await renameTo(tx, draft, written.get(SKILL_MD_PATH));
    const next = await bumpRevision(tx, draft, ctx.viewer.userId, name ? { name } : {});
    const summary = input.summary?.trim() || defaultSummary(written.size, deleted.length);
    await recordTurnRevision(
      tx,
      next,
      { kind: "agent", userId: ctx.viewer.userId, runId: t.runId },
      summary,
      { written, deleted },
    );
    // The turn holds the draft (SB-10, `agent_run_id`); the file set is what the agent knows, the
    // base of a later folder save's merge; and the agent has seen this revision.
    await markAgentSave(tx, ctx.teamId, draft.id, manifestOf(after), t.runId);
    await markToldInTx(tx, ctx.teamId, draft.id, t.threadId, next.rev);
    await recordAudit(tx, {
      action: "skill.draft.updated",
      teamId: ctx.teamId,
      target: { draftId: draft.id, via: "tool", runId: t.runId, toolCallId: t.toolCallId },
    });
    return {
      ok: true,
      result: {
        applied: true,
        created: false,
        ...draftSummary({ ...next, fileCount: after.size }),
        changed: [...written.keys(), ...deleted].sort(),
      },
    };
  });
}

/**
 * `edit_skill_draft` (KOBE-962, SB-8): file changes to a draft the member may edit, at the revision
 * the agent read (a stale one changes nothing and answers the current files), checked against the
 * draft's limits and path rules as a whole. Each change is part of the turn's one revision (author
 * agent, this run), and the turn holds the draft: members' edits meanwhile wait for its end
 * (SB-10). Without a draft id it starts a new draft from this conversation.
 */
export function editForAgent(
  ctx: DraftContext,
  t: AgentToolTarget,
  input: EditSkillDraftInput,
): Promise<AgentToolOutcome> {
  return runWithAuditContext(
    { actor: { kind: "user", id: ctx.viewer.userId }, ip: null, userAgent: null },
    async () => {
      if (
        !(await hitRateLimit(
          ctx.db,
          `skill-draft-agent-edit:${ctx.viewer.userId}`,
          AGENT_EDIT_RATE,
        ))
      )
        return refused("rate_limited", "Too many draft changes; wait a few minutes.");
      try {
        return input.draft_id === undefined
          ? await createForAgent(ctx, t, input)
          : await editExisting(ctx, t, input.draft_id, input);
      } catch (err) {
        if (!isSyncNameClash(err)) throw err;
        return refused(
          "invalid_skill",
          "Another draft from this conversation has that name; choose another name in SKILL.md.",
        );
      }
    },
  );
}
