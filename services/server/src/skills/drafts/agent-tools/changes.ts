import {
  SKILL_DRAFT_CHANGES_DRAFTS_MAX,
  SKILL_DRAFT_CHANGES_PATHS_MAX,
  SKILL_DRAFT_CHANGES_SUMMARIES_MAX,
  SKILL_NAME_PATTERN,
  type SkillDraftChangeNote,
} from "@kaiju/protocol";
import {
  and,
  eq,
  getMembership,
  skillDraftThreadTold,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { releaseEndedTurn } from "../queued-edits.js";
import { visibleDraft, type DraftRecord, type DraftViewer } from "../records.js";
import { renameTo } from "../service.js";
import { listRevisions, type Manifest, type RevisionRow } from "../revisions.js";

/**
 * "The agent is told what changed" (KOBE-962, skill builder SB-10). A conversation's drafts are the
 * ones it started (`from_thread_id`) and the ones its agent changed (an agent revision by one of
 * its runs). For each, what members changed since the agent in this conversation last saw it
 * (`skill_draft_thread_told`, per draft and conversation (KOBE-963): set when the agent reads or
 * edits the draft, and when a run start that carried the note is accepted) is the paths that
 * differ and the members' revision summaries: never content. Members' text is untrusted; the
 * sandbox fences it. (The per-draft `skill_drafts.agent_told_rev` of KOBE-962 was dropped by KOBE-969.)
 */

/** The most conversation drafts read for one note or list. */
export const CONVERSATION_DRAFTS_MAX = 20;

/** The drafts of this conversation the viewer may edit, newest change first. */
export async function conversationDrafts(
  tx: KaijuTx,
  teamId: string,
  viewer: DraftViewer,
  threadId: string,
): Promise<DraftRecord[]> {
  const res = await tx.execute<{ id: string }>(sql`
    SELECT d.id FROM skill_drafts d
     WHERE d.team_id = ${teamId} AND (d.owner_user_id = ${viewer.userId} OR d.shared)
       AND (d.from_thread_id = ${threadId} OR EXISTS (
             SELECT 1 FROM skill_draft_revisions r
               JOIN runs ru ON ru.team_id = r.team_id AND ru.id = r.run_id
              WHERE r.team_id = d.team_id AND r.draft_id = d.id
                AND ru.team_id = ${teamId} AND ru.thread_id = ${threadId}))
     ORDER BY d.updated_at DESC, d.id DESC
     LIMIT ${CONVERSATION_DRAFTS_MAX}`);
  const out: DraftRecord[] = [];
  for (const { id } of res.rows) {
    const seen = await visibleDraft(tx, teamId, id, viewer);
    // A turn that has ended releases its held edits first (as every read of a draft does), so a
    // run start right after the turn already sees them.
    const draft = seen?.agentRunId
      ? await releaseEndedTurn(
          tx,
          (await visibleDraft(tx, teamId, id, viewer, true)) ?? seen,
          renameTo,
        )
      : seen;
    if (draft) out.push(draft);
  }
  return out;
}

/**
 * The revision the agent in this conversation last saw: its told revision there, else its own
 * newest one from this thread.
 */
async function baseRev(
  tx: KaijuTx,
  draft: DraftRecord,
  threadId: string,
  revisions: readonly RevisionRow[],
): Promise<number | null> {
  const [told] = await tx
    .select({ rev: skillDraftThreadTold.toldRev })
    .from(skillDraftThreadTold)
    .where(
      and(
        eq(skillDraftThreadTold.teamId, draft.teamId),
        eq(skillDraftThreadTold.draftId, draft.id),
        eq(skillDraftThreadTold.threadId, threadId),
      ),
    );
  if (told) return told.rev;
  const agentRuns = revisions.filter((r) => r.authorKind === "agent" && r.runId !== null);
  if (agentRuns.length === 0) return null;
  const res = await tx.execute<{ id: string }>(sql`
    SELECT id FROM runs WHERE team_id = ${draft.teamId} AND thread_id = ${threadId}
       AND id IN (${sql.join(
         agentRuns.map((r) => sql`${r.runId}`),
         sql`, `,
       )})`);
  const mine = new Set(res.rows.map((r) => r.id));
  return agentRuns.find((r) => r.runId !== null && mine.has(r.runId))?.rev ?? null;
}

function diff(before: Manifest, after: Manifest): SkillDraftChangeNote["changes"] {
  const out: { path: string; kind: "added" | "edited" | "deleted" }[] = [];
  for (const [path, sha] of after) {
    const was = before.get(path);
    if (was === undefined) out.push({ path, kind: "added" });
    else if (was !== sha) out.push({ path, kind: "edited" });
  }
  for (const path of before.keys()) if (!after.has(path)) out.push({ path, kind: "deleted" });
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** What members changed in `draft` since the agent last saw it, or null for nothing. */
export async function memberChangesSince(
  tx: KaijuTx,
  draft: DraftRecord,
  threadId: string,
): Promise<SkillDraftChangeNote | null> {
  const revisions = await listRevisions(tx, draft.teamId, draft.id);
  const base = await baseRev(tx, draft, threadId, revisions);
  if (base === null) return null;
  const members = revisions.filter((r) => r.rev > base && r.authorKind === "member");
  const [head] = revisions;
  if (members.length === 0 || !head || !SKILL_NAME_PATTERN.test(draft.name)) return null;
  const before = revisions.find((r) => r.rev <= base);
  const changes = before ? diff(before.files, head.files) : [];
  if (before && changes.length === 0) return null;
  return {
    draft_id: draft.id,
    name: draft.name,
    rev: draft.rev,
    changes: changes.slice(0, SKILL_DRAFT_CHANGES_PATHS_MAX),
    more: Math.max(0, changes.length - SKILL_DRAFT_CHANGES_PATHS_MAX),
    // Oldest first, the newest few.
    summaries: members
      .slice(0, SKILL_DRAFT_CHANGES_SUMMARIES_MAX)
      .reverse()
      .map((r) => r.summary),
  };
}

/** The agent in conversation `threadId` saw the draft at `rev` (it never goes back). */
export async function markToldInTx(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
  threadId: string,
  rev: number,
): Promise<void> {
  await tx
    .insert(skillDraftThreadTold)
    .values({ teamId, draftId, threadId, toldRev: rev })
    .onConflictDoUpdate({
      target: [
        skillDraftThreadTold.teamId,
        skillDraftThreadTold.draftId,
        skillDraftThreadTold.threadId,
      ],
      set: {
        toldRev: sql`greatest(${skillDraftThreadTold.toldRev}, ${rev})`,
        toldAt: sql`now()`,
      },
    });
}

export interface UntoldDraftChanges {
  readonly notes: readonly SkillDraftChangeNote[];
}

/** `run.start.skill_draft_changes` for a run of `threadId`: the member's drafts with news. */
export async function untoldDraftChanges(
  db: KaijuDb,
  owner: { readonly teamId: string; readonly userId: string },
  threadId: string,
): Promise<UntoldDraftChanges> {
  const role = await getMembership(db, owner.teamId, owner.userId);
  if (role === null) return { notes: [] };
  return withTeam(db, owner.teamId, async (tx) => {
    const notes: SkillDraftChangeNote[] = [];
    const viewer = { userId: owner.userId, role };
    for (const draft of await conversationDrafts(tx, owner.teamId, viewer, threadId)) {
      const note = await memberChangesSince(tx, draft, threadId);
      if (note) notes.push(note);
      if (notes.length >= SKILL_DRAFT_CHANGES_DRAFTS_MAX) break;
    }
    return { notes };
  });
}

/** A run start of conversation `threadId` that carried `notes` was accepted: its agent was told. */
export async function markDraftsTold(
  db: KaijuDb,
  teamId: string,
  threadId: string,
  notes: readonly Pick<SkillDraftChangeNote, "draft_id" | "rev">[],
): Promise<void> {
  if (notes.length === 0) return;
  await withTeam(db, teamId, async (tx) => {
    for (const n of notes) await markToldInTx(tx, teamId, n.draft_id, threadId, n.rev);
  });
}
