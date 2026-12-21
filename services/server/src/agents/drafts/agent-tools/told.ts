import {
  AGENT_DRAFT_CHANGES_AGENTS_MAX,
  AGENT_DRAFT_CHANGES_SUMMARIES_MAX,
  AGENT_DRAFT_NOTE_FIELDS,
  type AgentDraftChangeNote,
  type AgentDraftNoteField,
} from "@kaiju/protocol";
import { getMembership, sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { inLocation, type AgentRecord } from "../../store.js";
import { draftKeyOf, type DraftKey } from "../keys.js";
import { listRevisions, scenariosDiffer } from "../revisions.js";
import { releaseIfEnded } from "../service.js";
import { editableAgent } from "./authorize.js";
import { markToldInTx } from "./changes.js";

/**
 * "The next turn is told what changed" for agent drafts (KOBE-1045, Agent builder 5.2, AB-11; the
 * skill builder's SB-10, `skills/drafts/agent-tools/changes.ts`). A conversation's agent drafts are
 * the ones its agent read or changed (`agent_draft_thread_told`, set by every draft tool that sees
 * a draft, and when a run start that carried the note is accepted). For each draft the member may
 * still edit, what members changed since the agent last saw it is the fields their revisions
 * changed (and whether the scenarios changed) with the revisions' one-line summaries: never
 * values. Members' text is untrusted; the sandbox fences it.
 */

/** The most conversation drafts read for one note. */
const CONVERSATION_AGENTS_MAX = 20;

const NOTE_FIELDS: ReadonlySet<string> = new Set(AGENT_DRAFT_NOTE_FIELDS);

/** What members changed in the draft after revision `toldRev`, or null for nothing. */
export async function memberChangesSince(
  tx: KaijuTx,
  key: DraftKey,
  agent: AgentRecord,
  toldRev: number,
): Promise<AgentDraftChangeNote | null> {
  if (agent.revision <= toldRev) return null;
  const revisions = await listRevisions(tx, key);
  const members = revisions.filter((r) => r.rev > toldRev && r.authorKind === "member");
  if (members.length === 0) return null;
  const changed = new Set<string>(members.flatMap((r) => r.fields));
  const [head] = revisions;
  const before = revisions.find((r) => r.rev <= toldRev);
  if (head && before && scenariosDiffer(before.scenarios, head.scenarios)) changed.add("scenarios");
  const fields = AGENT_DRAFT_NOTE_FIELDS.filter(
    (f): f is AgentDraftNoteField => changed.has(f) && NOTE_FIELDS.has(f),
  );
  return {
    agent_id: agent.id,
    name: agent.frontmatter.name,
    rev: agent.revision,
    fields,
    // Oldest first, the newest few.
    summaries: members
      .slice(0, AGENT_DRAFT_CHANGES_SUMMARIES_MAX)
      .reverse()
      .map((r) => r.summary),
  };
}

/**
 * `run.start.agent_draft_changes` for a run of `threadId`: the drafts its agent worked on that the
 * member may still edit and that members changed since. A turn that ended releases its held edits
 * first (as every read of a draft does), so they are news for the next turn.
 */
export async function untoldAgentDraftChanges(
  db: KaijuDb,
  owner: { readonly teamId: string; readonly userId: string },
  threadId: string,
): Promise<AgentDraftChangeNote[]> {
  const role = await getMembership(db, owner.teamId, owner.userId);
  if (role === null) return [];
  const told = await withTeam(db, owner.teamId, (tx) =>
    tx.execute<{ agent_id: string; told_rev: number }>(sql`
      SELECT agent_id, told_rev FROM agent_draft_thread_told
       WHERE team_id = ${owner.teamId} AND thread_id = ${threadId}
       ORDER BY told_at DESC LIMIT ${CONVERSATION_AGENTS_MAX}`),
  );
  const ctx = { db, teamId: owner.teamId, userId: owner.userId, role };
  const notes: AgentDraftChangeNote[] = [];
  for (const row of told.rows) {
    const found = await editableAgent(ctx, row.agent_id);
    if (!found) continue;
    const { location } = found;
    const agent = (await releaseIfEnded(db, location, found.agent.id)) ?? found.agent;
    const note = await inLocation(db, location, (tx) =>
      memberChangesSince(tx, draftKeyOf(location, agent.id), agent, row.told_rev),
    );
    if (note) notes.push(note);
    if (notes.length >= AGENT_DRAFT_CHANGES_AGENTS_MAX) break;
  }
  return notes;
}

/** A run start of conversation `threadId` that carried `notes` was accepted: its agent was told. */
export async function markAgentDraftsTold(
  db: KaijuDb,
  teamId: string,
  threadId: string,
  notes: readonly { readonly agent_id: string; readonly rev: number }[],
): Promise<void> {
  if (notes.length === 0) return;
  await withTeam(db, teamId, async (tx) => {
    for (const n of notes) await markToldInTx(tx, { teamId, threadId }, n.agent_id, n.rev);
  });
}
