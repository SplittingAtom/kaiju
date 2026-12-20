import {
  changedDraftFields,
  draftField,
  isDangerousMode,
  validateAgentDefinition,
  withDraftField,
  type AgentDraftField,
  type AgentDraftState,
  type AgentFileIssue,
} from "@kaiju/agent-file";
import type { AuditActor, KaijuDb, KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { logger } from "../../logger.js";
import {
  auditDangerousChange,
  auditTeam,
  findAgent,
  inLocation,
  lockAgent,
  type AgentLocation,
  type AgentRecord,
  type AgentSource,
} from "../store.js";
import { draftKeyOf, type DraftKey } from "./keys.js";
import { dropHeld, holdChange, listHeld, type HeldChange } from "./held.js";
import {
  changedSummary,
  ensureBaseline,
  listRevisions,
  notifyAgentDraftChanged,
  recordRevision,
  revisionState,
  stateOf,
} from "./revisions.js";
import { turnState, type TurnState } from "./turn.js";
import { setHolder, writeDraftRow } from "./write.js";

/**
 * Agent draft writes with revisions and held edits (KOBE-1030, Agent builder 5.1, 5.2, AB-2,
 * AB-15). The agent row stays the one draft; every write is compare-and-set on its `revision`
 * (a stale one changes nothing and answers with the current draft), records a revision, and is
 * audited. While an agent turn holds the draft a member's save is held per field instead, with no
 * revision check, and applied after the turn as one member revision per author. The end of a turn
 * is noticed by the run transition listener and again by the next read or write of the draft.
 */

export type DraftError =
  | { readonly error: "not_found" | "archived" | "agent_turn" }
  | { readonly error: "stale_revision"; readonly agent: AgentRecord }
  | { readonly error: "invalid_agent"; readonly issues: readonly AgentFileIssue[] }
  | { readonly error: "dangerous_forbidden" | "dangerous_from_chat" | "admin_required" }
  | { readonly error: "nothing_to_undo" | "no_such_revision" | "no_such_change" };

export type DraftResult<T> = ({ readonly ok: true } & T) | ({ readonly ok: false } & DraftError);

const fail = <T>(e: DraftError): DraftResult<T> => ({ ok: false, ...e });

/** The audit actor of a member's own change (the request's user when absent). */
const memberActor = (userId: string): AuditActor => ({ kind: "user", id: userId });

/** `agent.draft.revised` for a new revision. */
export async function auditRevised(
  tx: KaijuTx,
  location: AgentLocation,
  agent: AgentRecord,
  r: {
    readonly authorKind: "member" | "agent";
    readonly fields: readonly AgentDraftField[];
    readonly runId?: string;
    readonly actor?: AuditActor;
  },
): Promise<void> {
  await recordAudit(tx, {
    ...(r.actor ? { actor: r.actor } : {}),
    action: "agent.draft.revised",
    teamId: auditTeam(location),
    target: {
      agentId: agent.id,
      scope: location.scope,
      slug: agent.slug,
      draftRevision: agent.revision,
      authorKind: r.authorKind,
      fields: [...r.fields],
      ...(r.runId ? { runId: r.runId } : {}),
    },
  });
}

/** The draft validated as an agent definition, or why not. */
export function validState(
  state: AgentDraftState,
): { ok: true; state: AgentDraftState } | { ok: false; issues: readonly AgentFileIssue[] } {
  const valid = validateAgentDefinition({ frontmatter: state.frontmatter, prompt: state.prompt });
  if (!valid.ok) return { ok: false, issues: valid.issues };
  return { ok: true, state: { ...valid.definition, memory: state.memory } };
}

const groupByAuthor = (held: readonly HeldChange[]) => {
  const groups = new Map<string, HeldChange[]>();
  for (const h of held) groups.set(h.authorUserId, [...(groups.get(h.authorUserId) ?? []), h]);
  return [...groups.values()];
};

const heldSummary = (n: number) =>
  `Applied ${n} edit${n === 1 ? "" : "s"} made during the agent's turn`;

/**
 * Releases the draft once the turn that held it has ended: the held member edits applied on top
 * (one revision per author; a member's edit of a setting drops the agent's pending widening of
 * it; a group that no longer makes a valid agent is dropped and logged), then the hold cleared.
 * The caller knows the turn is over. Returns the agent as it is afterwards.
 */
export async function releaseEndedTurn(
  tx: KaijuTx,
  location: AgentLocation,
  agent: AgentRecord,
): Promise<AgentRecord> {
  if (agent.builderRunId === null) return agent;
  const key = draftKeyOf(location, agent.id);
  let current = agent;
  for (const group of groupByAuthor(await listHeld(tx, key, "queued"))) {
    const author = group[0]?.authorUserId;
    if (!author) continue;
    let next = stateOf(current);
    for (const h of group) next = withDraftField(next, h.field, h.value);
    const fields = changedDraftFields(stateOf(current), next);
    if (fields.length === 0) continue;
    const valid = validState(next);
    if (!valid.ok) {
      logger.warn({ agentId: agent.id }, "agent drafts: held edits dropped, not a valid agent");
      continue;
    }
    for (const field of fields) await dropHeld(tx, key, { kind: "widening", field });
    await ensureBaseline(tx, key, current, author);
    const wasDangerous = isDangerousMode(current.frontmatter);
    current = await writeDraftRow(tx, location, current, valid.state);
    const by = { kind: "member", userId: author } as const;
    await recordRevision(tx, key, {
      rev: current.revision,
      author: by,
      summary: heldSummary(group.length),
      fields,
      state: valid.state,
    });
    await auditDangerousChange(
      tx,
      location,
      current,
      wasDangerous,
      valid.state,
      memberActor(author),
    );
    await auditRevised(tx, location, current, {
      authorKind: "member",
      fields,
      actor: memberActor(author),
    });
  }
  await dropHeld(tx, key, { kind: "queued" });
  current = await setHolder(tx, location, current, null);
  await notifyAgentDraftChanged(tx, agent.id);
  return current;
}

const RETRY = Symbol("retry");

/**
 * Runs `fn` on the agent's draft, locked, in the location's transaction, with the turn holding it
 * (read in the run's team first) and an ended turn released before. Retried when the holding turn
 * changed between the two reads.
 */
export async function withDraft<T>(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  fn: (tx: KaijuTx, agent: AgentRecord, turn: TurnState) => Promise<DraftResult<T>>,
): Promise<DraftResult<T>> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const seen = await findAgent(db, location, agentId);
    if (!seen) return fail({ error: "not_found" });
    const turn = await turnState(db, seen);
    const result = await inLocation(db, location, async (tx) => {
      let agent = await lockAgent(tx, location, agentId);
      if (!agent) return fail<T>({ error: "not_found" });
      if (agent.builderRunId !== turn.runId) return RETRY;
      if (agent.builderRunId !== null && !turn.active)
        agent = await releaseEndedTurn(tx, location, agent);
      return fn(tx, agent, turn.active ? turn : { runId: null, active: false });
    });
    if (result !== RETRY) return result;
  }
  // The holder keeps moving: treat the draft as held by an agent turn.
  return fail({ error: "agent_turn" });
}

/** Releases the draft when the turn holding it has ended (on reads); the draft afterwards. */
export async function releaseIfEnded(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
): Promise<AgentRecord | null> {
  const agent = await findAgent(db, location, agentId);
  if (!agent || agent.builderRunId === null) return agent;
  const turn = await turnState(db, agent);
  if (turn.active) return agent;
  const released = await withDraft(db, location, agentId, async (_tx, current) => ({
    ok: true,
    agent: current,
  }));
  return released.ok ? released.agent : agent;
}

export interface MemberSave {
  readonly userId: string;
  /** The definition the member saves (validated by the caller). */
  readonly state: Omit<AgentDraftState, "memory">;
  /** The draft memory setting; undefined keeps it. */
  readonly memory?: AgentDraftState["memory"] | undefined;
  /** The revision the member saw (`If-Match`); undefined overwrites (`*`). */
  readonly expectedRevision?: number | undefined;
  readonly source: Exclude<AgentSource, "fork" | "adopt">;
  /** Runs in the same transaction after a direct save (KOBE-494: the Customized mark). */
  readonly afterWrite?: (tx: KaijuTx) => Promise<void>;
  /**
   * Runs in a direct save's transaction after the row is written and before its revision is
   * recorded, so the revision includes what it changes (KOBE-1032: an import's scenarios).
   */
  readonly beforeRevision?: (tx: KaijuTx) => Promise<void>;
}

/** The base a held save is compared with: the revision the member saw, else the draft. */
async function heldBase(
  tx: KaijuTx,
  key: DraftKey,
  agent: AgentRecord,
  expected: number | undefined,
): Promise<AgentDraftState> {
  if (expected === undefined || expected === agent.revision) return stateOf(agent);
  const seen = (await listRevisions(tx, key)).find((r) => r.rev === expected);
  return seen ? revisionState(tx, key, seen) : stateOf(agent);
}

/**
 * A member's save of the whole draft (the builder, the Agents page, the gallery console). Direct:
 * rev-checked, one member revision (coalesced with their saves of the last minute), audited. While
 * an agent turn holds the draft: the fields the member changed (against the revision they saw) are
 * held, `held` names them, and nothing else changes.
 */
export function saveMemberDraft(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  save: MemberSave,
): Promise<DraftResult<{ agent: AgentRecord; held: AgentDraftField[] }>> {
  return withDraft(db, location, agentId, async (tx, agent, turn) => {
    if (agent.archivedAt) return fail({ error: "archived" });
    const key = draftKeyOf(location, agent.id);
    if (turn.active) {
      const base = await heldBase(tx, key, agent, save.expectedRevision);
      const submitted = {
        ...save.state,
        memory: save.memory === undefined ? base.memory : save.memory,
      };
      const fields = changedDraftFields(base, submitted);
      for (const field of fields)
        await holdChange(tx, key, {
          field,
          kind: "queued",
          value: draftField(submitted, field),
          authorUserId: save.userId,
        });
      return { ok: true, agent, held: fields };
    }
    if (save.expectedRevision !== undefined && agent.revision !== save.expectedRevision)
      return fail({ error: "stale_revision", agent });
    const before = stateOf(agent);
    const next: AgentDraftState = {
      ...save.state,
      memory: save.memory === undefined ? agent.draftMemory : save.memory,
    };
    const fields = changedDraftFields(before, next);
    await ensureBaseline(tx, key, agent, save.userId);
    const saved = await writeDraftRow(tx, location, agent, next);
    await save.beforeRevision?.(tx);
    await recordRevision(tx, key, {
      rev: saved.revision,
      author: { kind: "member", userId: save.userId },
      summary: changedSummary(fields),
      fields,
      state: next,
    });
    await auditDangerousChange(tx, location, saved, isDangerousMode(agent.frontmatter), next);
    await recordAudit(tx, {
      action: "agent.updated",
      teamId: auditTeam(location),
      target: {
        agentId: saved.id,
        scope: location.scope,
        slug: saved.slug,
        revision: saved.revision,
        source: save.source,
      },
    });
    await auditRevised(tx, location, saved, { authorKind: "member", fields });
    await save.afterWrite?.(tx);
    return { ok: true, agent: saved, held: [] };
  });
}
