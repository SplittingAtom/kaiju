import {
  formatSkillDraftChange,
  SKILL_DRAFT_CHANGE_NAME_MAX,
  type SkillDraftChange,
} from "@kaiju/protocol";
import { and, count, eq, skillDraftQueuedEdits, users, type KaijuTx } from "@kaiju/db";
import type { RunEventHub } from "../../event-stream/hub.js";
import type { StreamTimings } from "../../event-stream/stream.js";
import { createWorkspaceHintStream } from "../../workspace-files/hint-stream.js";
import { actorName } from "../../workspace-files/changes.js";
import { agentTurnActive } from "./queued-edits.js";
import { visibleDraft, type DraftViewer } from "./records.js";
import { headRevision } from "./revisions.js";

/**
 * `skill_draft.changed` (KOBE-961, skill builder 6.1): what an open editor of one draft hears.
 * Every read is the viewer's own draft read (`visibleDraft`: the author, or a co-editor of a
 * shared draft, inside `withTeam` of the session's team), so a hint for a draft the caller can't
 * open sends nothing but `gone`. The stream sends `skill_draft.state` first (the catch-up), then
 * `skill_draft.changed` whenever the draft's revision, its newest kept revision, the agent turn
 * holding it or its queued edits change. Hints, debounce, keep-alives and revalidation are the
 * workspace streams' pump (`hint-stream.ts`).
 */

const GONE = (draftId: string): SkillDraftChange => ({
  draft_id: draftId,
  rev: 0,
  revision: null,
  agent_turn: false,
  queued_edits: 0,
  gone: true,
});

/** The change as the viewer may see it now; `gone` when they can no longer open the draft. */
export async function readDraftChange(
  tx: KaijuTx,
  teamId: string,
  draftId: string,
  viewer: DraftViewer,
): Promise<SkillDraftChange> {
  const draft = await visibleDraft(tx, teamId, draftId, viewer);
  if (!draft) return GONE(draftId);
  const head = await headRevision(tx, teamId, draftId);
  const [author] = head
    ? await tx.select({ name: users.name }).from(users).where(eq(users.id, head.authorUserId))
    : [];
  const [queued] = await tx
    .select({ n: count() })
    .from(skillDraftQueuedEdits)
    .where(
      and(eq(skillDraftQueuedEdits.teamId, teamId), eq(skillDraftQueuedEdits.draftId, draftId)),
    );
  return {
    draft_id: draftId,
    rev: draft.rev,
    revision: head
      ? {
          rev: head.rev,
          author: {
            kind: head.authorKind,
            user_id: head.authorUserId,
            name: actorName(author?.name ?? null)?.slice(0, SKILL_DRAFT_CHANGE_NAME_MAX) ?? null,
            run_id: head.runId,
          },
          summary: head.summary,
          at: head.createdAt.toISOString(),
          restored_from: head.restoredFrom,
        }
      : null,
    agent_turn: await agentTurnActive(tx, draft),
    queued_edits: queued?.n ?? 0,
    gone: false,
  };
}

export interface DraftChangeStreamInput {
  readonly userId: string;
  readonly draftId: string;
  readonly hub: RunEventHub;
  /** The change as the viewer may see it now. */
  readonly read: () => Promise<SkillDraftChange>;
  /** Whether the session and the caller's role still allow drafts in this team. */
  readonly revalidate: () => Promise<boolean>;
  readonly timings?: Partial<StreamTimings>;
  readonly debounceMs?: number;
  readonly onEnd?: () => void;
  readonly abortConnection?: (() => void) | undefined;
}

/** What tells two reads apart for the editor (an unchanged read sends nothing). */
const signatureOf = (c: SkillDraftChange) =>
  `${c.rev}:${c.revision?.rev ?? 0}:${c.agent_turn}:${c.queued_edits}:${c.gone}`;

export function createDraftChangeStream(input: DraftChangeStreamInput): ReadableStream<Uint8Array> {
  let last = "";
  const { read, draftId, hub, ...rest } = input;
  return createWorkspaceHintStream({
    ...rest,
    hub,
    subscribe: (subscriber) => hub.subscribeSkillDraft(draftId, subscriber),
    component: "skill-draft-change-stream",
    async produce(first) {
      const change = await read();
      const signature = signatureOf(change);
      if (!first && signature === last) return "";
      last = signature;
      const text = formatSkillDraftChange(
        first ? "skill_draft.state" : "skill_draft.changed",
        change,
      );
      return change.gone ? { text, end: true } : text;
    },
  });
}
