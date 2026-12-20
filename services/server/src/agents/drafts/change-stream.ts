import {
  AGENT_DRAFT_CHANGE_NAME_MAX,
  formatAgentDraftChange,
  type AgentDraftChange,
} from "@kaiju/protocol";
import { eq, users, type KaijuDb } from "@kaiju/db";
import type { RunEventHub } from "../../event-stream/hub.js";
import type { StreamTimings } from "../../event-stream/stream.js";
import { createWorkspaceHintStream } from "../../workspace-files/hint-stream.js";
import { actorName } from "../../workspace-files/changes.js";
import { inLocation, type AgentLocation, type AgentRecord } from "../store.js";
import { heldCounts } from "./held.js";
import { draftKeyOf } from "./keys.js";
import { headRevision } from "./revisions.js";
import { turnState } from "./turn.js";

/**
 * `agent_draft.changed` (KOBE-1030, Agent builder 5.2): what an open editor of one agent draft
 * hears. Every read resolves the agent again with the viewer's own rights (the route's
 * `resolve`: an agent the caller may still edit, wherever it lives now, so a draft made
 * team-owned keeps streaming), so a hint for a draft the caller can't edit sends nothing but
 * `gone`. The stream sends `agent_draft.state` first (the catch-up), then `agent_draft.changed`
 * whenever the draft's revision, its newest revision, the turn holding it or its held changes
 * change. Hints, debounce, keep-alives and revalidation are the workspace streams' pump.
 */

const GONE = (agentId: string): AgentDraftChange => ({
  agent_id: agentId,
  rev: 0,
  revision: null,
  agent_turn: false,
  held_changes: 0,
  pending_widenings: 0,
  gone: true,
});

/** The draft the viewer may edit now, and where it lives; null when they can't. */
export type EditableDraft = () => Promise<{
  readonly agent: AgentRecord;
  readonly location: AgentLocation;
} | null>;

/** The change as the viewer may see it now; `gone` when they can no longer edit the draft. */
export async function readAgentDraftChange(
  db: KaijuDb,
  agentId: string,
  resolve: EditableDraft,
): Promise<AgentDraftChange> {
  const found = await resolve();
  if (!found) return GONE(agentId);
  const { agent, location } = found;
  const turn = await turnState(db, agent);
  const key = draftKeyOf(location, agent.id);
  const { head, counts, name } = await inLocation(db, location, async (tx) => {
    const head = await headRevision(tx, key);
    const [author] = head
      ? await tx.select({ name: users.name }).from(users).where(eq(users.id, head.authorUserId))
      : [];
    return { head, counts: await heldCounts(tx, key), name: author?.name ?? null };
  });
  return {
    agent_id: agent.id,
    rev: agent.revision,
    revision: head
      ? {
          rev: head.rev,
          author: {
            kind: head.authorKind,
            user_id: head.authorUserId,
            name: actorName(name)?.slice(0, AGENT_DRAFT_CHANGE_NAME_MAX) || null,
            run_id: head.runId,
          },
          summary: head.summary,
          fields: [...head.fields],
          at: head.createdAt.toISOString(),
          restored_from: head.restoredFrom,
        }
      : null,
    agent_turn: turn.active,
    held_changes: counts.queued,
    pending_widenings: counts.widening,
    gone: false,
  };
}

export interface AgentDraftStreamInput {
  readonly userId: string;
  readonly agentId: string;
  readonly hub: RunEventHub;
  readonly read: () => Promise<AgentDraftChange>;
  /** Whether the session (and the caller's role) still allow it. */
  readonly revalidate: () => Promise<boolean>;
  readonly timings?: Partial<StreamTimings>;
  readonly debounceMs?: number;
  readonly onEnd?: () => void;
  readonly abortConnection?: (() => void) | undefined;
}

const signatureOf = (c: AgentDraftChange) =>
  `${c.rev}:${c.revision?.rev ?? 0}:${c.agent_turn}:${c.held_changes}:${c.pending_widenings}:${c.gone}`;

export function createAgentDraftStream(input: AgentDraftStreamInput): ReadableStream<Uint8Array> {
  let last = "";
  const { read, agentId, hub, ...rest } = input;
  return createWorkspaceHintStream({
    ...rest,
    hub,
    subscribe: (subscriber) => hub.subscribeAgentDraft(agentId, subscriber),
    component: "agent-draft-change-stream",
    async produce(first) {
      const change = await read();
      const signature = signatureOf(change);
      if (!first && signature === last) return "";
      last = signature;
      const text = formatAgentDraftChange(
        first ? "agent_draft.state" : "agent_draft.changed",
        change,
      );
      return change.gone ? { text, end: true } : text;
    },
  });
}
