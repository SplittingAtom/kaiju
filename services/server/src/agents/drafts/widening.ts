import {
  changedDraftFields,
  classifyAgentChange,
  draftFieldLabel,
  isDangerousMode,
  isWideningField,
  withDraftField,
  type AgentChangeUniverse,
  type AgentDraftField,
  type AgentDraftState,
  type AgentPowerState,
  type WideningSetting,
} from "@kaiju/agent-file";
import type { AuditActor, KaijuDb, KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { currentMemory } from "../versions/records.js";
import { auditDangerousChange, auditTeam, type AgentLocation, type AgentRecord } from "../store.js";
import { dropHeld, holdChange, pendingWidening } from "./held.js";
import { draftKeyOf } from "./keys.js";
import { ensureBaseline, notifyAgentDraftChanged, recordRevision, stateOf } from "./revisions.js";
import { auditRevised, validState, withDraft, type DraftResult } from "./service.js";
import { setHolder, writeDraftRow } from "./write.js";

/**
 * The chat agent's edits and the member's Confirm (KOBE-1030, Agent builder 5.5, AB-3, §7). An
 * agent's change applies text settings and narrowings at once, as its turn's revision; a change
 * that widens tools, connectors, approval mode or memory is not applied but held as a pending
 * widening (one per setting, the newest replaces the older) for a member to confirm in the builder.
 * Dangerous mode is never accepted from the chat, and confirming any widening on a Dangerous agent
 * needs a team or site admin. The draft tools that call {@link applyAgentDraftEdit} are AGB-5;
 * Confirm and Dismiss are member-session routes (`routes/agents/drafts.ts`).
 */

/** The powers the classifier reads, memory resolved to the version in force when not set. */
async function powersOf(
  tx: KaijuTx,
  location: AgentLocation,
  agent: AgentRecord,
  state: AgentDraftState,
): Promise<AgentPowerState> {
  return {
    frontmatter: state.frontmatter,
    memory: state.memory ?? (await currentMemory(tx, location, agent)),
  };
}

export interface AgentEdit {
  /** The member whose agent makes the change, its run and the run's team. */
  readonly userId: string;
  readonly runId: string;
  readonly runTeamId: string;
  /** The revision the agent read (the tool's rev check). */
  readonly expectedRevision: number;
  /** New values by field (undefined removes the key). */
  readonly changes: ReadonlyMap<AgentDraftField, unknown>;
  /** The agent's one-line summary of the change. */
  readonly summary: string;
  readonly universe: AgentChangeUniverse;
  /** The audit actor (the agent acting for the member in the run). */
  readonly actor?: AuditActor;
}

export type AgentEditResult = DraftResult<{
  agent: AgentRecord;
  applied: AgentDraftField[];
  pending: WideningSetting[];
}>;

/** An agent's change of the draft in its turn (see the module comment). */
export function applyAgentDraftEdit(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  edit: AgentEdit,
): Promise<AgentEditResult> {
  return withDraft(db, location, agentId, async (tx, agent, turn): Promise<AgentEditResult> => {
    if (agent.archivedAt) return { ok: false, error: "archived" };
    if (agent.revision !== edit.expectedRevision)
      return { ok: false, error: "stale_revision", agent };
    // Another run's turn still holds it: that turn's edits come first.
    if (turn.active && turn.runId !== edit.runId) return { ok: false, error: "agent_turn" };
    if (edit.changes.get("approval_mode") === "dangerous")
      return { ok: false, error: "dangerous_from_chat" };
    const key = draftKeyOf(location, agent.id);
    const current = stateOf(agent);
    let proposed = current;
    for (const [field, value] of edit.changes) proposed = withDraftField(proposed, field, value);
    const classification = classifyAgentChange(
      await powersOf(tx, location, agent, current),
      await powersOf(tx, location, agent, proposed),
      edit.universe,
    );
    let next = current;
    const pending: WideningSetting[] = [];
    for (const [field, value] of edit.changes) {
      if (isWideningField(field) && classification.settings[field].direction === "widened") {
        pending.push(field);
        await holdChange(tx, key, {
          field,
          kind: "widening",
          value,
          authorUserId: edit.userId,
          runId: edit.runId,
          classification: classification.settings[field],
        });
        await recordAudit(tx, {
          ...(edit.actor ? { actor: edit.actor } : {}),
          action: "agent.draft.widening_proposed",
          teamId: auditTeam(location),
          target: {
            agentId: agent.id,
            scope: location.scope,
            slug: agent.slug,
            setting: field,
            added: [...classification.settings[field].added].slice(0, 200),
            runId: edit.runId,
          },
        });
      } else {
        next = withDraftField(next, field, value);
      }
    }
    const fields = changedDraftFields(current, next);
    let saved = agent;
    if (fields.length > 0) {
      const valid = validState(next);
      if (!valid.ok) return { ok: false, error: "invalid_agent", issues: valid.issues };
      await ensureBaseline(tx, key, agent, edit.userId);
      saved = await writeDraftRow(tx, location, agent, valid.state);
      await recordRevision(tx, key, {
        rev: saved.revision,
        author: { kind: "agent", userId: edit.userId, runId: edit.runId },
        summary: edit.summary,
        fields,
        state: valid.state,
      });
      await auditRevised(tx, location, saved, {
        authorKind: "agent",
        fields,
        runId: edit.runId,
        ...(edit.actor ? { actor: edit.actor } : {}),
      });
    }
    // The turn holds the draft from its first change on: member edits wait for its end.
    if (fields.length > 0 || pending.length > 0) {
      saved = await setHolder(tx, location, saved, { runId: edit.runId, teamId: edit.runTeamId });
      await notifyAgentDraftChanged(tx, agent.id);
    }
    return { ok: true, agent: saved, applied: fields, pending };
  });
}

type Decided = DraftResult<{ agent: AgentRecord }>;

export interface WideningDecision {
  readonly userId: string;
  /** AC1: whether the caller is a team or site admin (Dangerous agents need one). */
  readonly mayDangerous: boolean;
  /** The revision the member saw, when they sent one. */
  readonly expectedRevision?: number | undefined;
}

/** A member confirms a pending widening: applied as a member revision (audited). */
export function confirmWidening(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  setting: WideningSetting,
  decision: WideningDecision,
): Promise<DraftResult<{ agent: AgentRecord }>> {
  return withDraft(db, location, agentId, async (tx, agent, turn): Promise<Decided> => {
    if (agent.archivedAt) return { ok: false, error: "archived" };
    if (turn.active) return { ok: false, error: "agent_turn" };
    if (decision.expectedRevision !== undefined && decision.expectedRevision !== agent.revision)
      return { ok: false, error: "stale_revision", agent };
    const key = draftKeyOf(location, agent.id);
    const held = await pendingWidening(tx, key, setting);
    if (!held) return { ok: false, error: "no_such_change" };
    if (isDangerousMode(agent.frontmatter) && !decision.mayDangerous)
      return { ok: false, error: "admin_required" };
    const current = stateOf(agent);
    const valid = validState(withDraftField(current, setting, held.value));
    if (!valid.ok) return { ok: false, error: "invalid_agent", issues: valid.issues };
    if (isDangerousMode(valid.state.frontmatter) && !decision.mayDangerous)
      return { ok: false, error: "dangerous_forbidden" };
    await dropHeld(tx, key, { kind: "widening", field: setting });
    await ensureBaseline(tx, key, agent, decision.userId);
    const saved = await writeDraftRow(tx, location, agent, valid.state);
    const fields = changedDraftFields(current, valid.state);
    await recordRevision(tx, key, {
      rev: saved.revision,
      author: { kind: "member", userId: decision.userId },
      summary: `Confirmed ${draftFieldLabel(setting)}`,
      fields,
      state: valid.state,
    });
    await auditDangerousChange(
      tx,
      location,
      saved,
      isDangerousMode(agent.frontmatter),
      valid.state,
    );
    await recordAudit(tx, {
      action: "agent.draft.widening_confirmed",
      teamId: auditTeam(location),
      target: {
        agentId: saved.id,
        scope: location.scope,
        slug: saved.slug,
        setting,
        draftRevision: saved.revision,
      },
    });
    await auditRevised(tx, location, saved, { authorKind: "member", fields });
    return { ok: true, agent: saved };
  });
}

/** A member dismisses a pending widening: dropped, the draft unchanged (audited). */
export function dismissWidening(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  setting: WideningSetting,
): Promise<DraftResult<{ agent: AgentRecord }>> {
  return withDraft(db, location, agentId, async (tx, agent): Promise<Decided> => {
    const key = draftKeyOf(location, agent.id);
    if ((await dropHeld(tx, key, { kind: "widening", field: setting })) === 0)
      return { ok: false, error: "no_such_change" };
    await recordAudit(tx, {
      action: "agent.draft.widening_dismissed",
      teamId: auditTeam(location),
      target: { agentId: agent.id, scope: location.scope, slug: agent.slug, setting },
    });
    return { ok: true, agent };
  });
}
