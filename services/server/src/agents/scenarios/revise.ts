import type { KaijuDb, KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { draftKeyOf } from "../drafts/keys.js";
import {
  ensureBaseline,
  recordRevision,
  stateOf,
  type RevisionAuthor,
} from "../drafts/revisions.js";
import { auditRevised, withDraft, type DraftResult } from "../drafts/service.js";
import { setHolder, writeDraftRow } from "../drafts/write.js";
import { auditTeam, type AgentLocation, type AgentRecord } from "../store.js";
import type { ScenarioWriteError } from "./store.js";

// A member's scenario change is a draft revision (KOBE-1032, spec agent-builder 5.2, 11 choice 2):
// under the draft's lock (AGB-1 `withDraft`), the draft's history gets its baseline first, the
// change is made, the draft's revision moves on by one (its definition unchanged), and a member
// revision records the new scenario set (`recordRevision` snapshots it) with a one-line summary,
// so Undo and restore put scenarios back and open editors hear `agent_draft.changed`. A member's
// change is refused while an agent turn holds the draft (scenarios have no held changes); the chat
// agent's (KOBE-1040) is checked at the revision it read and joins its turn's revision. Refused
// on an archived agent.

export type ScenarioChangeError = ScenarioWriteError | "agent_turn" | "archived" | "not_found";

export interface ScenarioChangeKind {
  readonly change: "created" | "updated" | "deleted";
  readonly ids: readonly string[];
}

export interface ScenarioChange<T> extends ScenarioChangeKind {
  readonly value: T;
  readonly summary: string;
  /** Several changes at once (the agent's batch): audited per kind; `change`/`ids` then unused. */
  readonly changes?: readonly ScenarioChangeKind[];
}

class Refused extends Error {
  constructor(readonly code: ScenarioWriteError) {
    super(code);
  }
}

/** The chat agent's turn making a scenario change (KOBE-1040, spec 5.2, 5.6). */
export interface AgentScenarioTurn {
  readonly runId: string;
  /** The run's team (the team that holds a personal or gallery draft's turn). */
  readonly runTeamId: string;
  /** The revision the agent read (the tool's rev check). */
  readonly expectedRevision: number;
}

export type AgentScenarioChangeError = ScenarioChangeError | "stale_revision";

type ChangeFn<T> = (
  tx: KaijuTx,
  agent: AgentRecord,
) => Promise<{ ok: true; change: ScenarioChange<T> } | { ok: false; error: ScenarioWriteError }>;

/** The audit line of a change: one per kind of change in it, with that kind's scenario ids. */
async function auditChanges(
  tx: KaijuTx,
  location: AgentLocation,
  agent: AgentRecord,
  changes: readonly ScenarioChangeKind[],
  runId: string | undefined,
): Promise<void> {
  for (const kind of ["created", "updated", "deleted"] as const) {
    const ids = changes.filter((c) => c.change === kind).flatMap((c) => c.ids);
    if (ids.length === 0) continue;
    await recordAudit(tx, {
      action: "agent.scenarios.changed",
      teamId: auditTeam(location),
      target: {
        agentId: agent.id,
        scope: agent.scope,
        slug: agent.slug,
        change: kind,
        scenarioIds: ids,
        ...(runId ? { runId } : {}),
      },
    });
  }
}

/** Runs `fn` under the draft's lock and records its change as a revision by `author`. */
async function revise<T>(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  author: RevisionAuthor,
  turn: AgentScenarioTurn | undefined,
  fn: ChangeFn<T>,
): Promise<
  | { ok: true; value: T; agent: AgentRecord }
  | { ok: false; error: AgentScenarioChangeError; agent?: AgentRecord }
> {
  try {
    const result = await withDraft(
      db,
      location,
      agentId,
      async (tx, agent, holder): Promise<DraftResult<{ value: T; agent: AgentRecord }>> => {
        if (agent.archivedAt) return { ok: false, error: "archived" };
        if (turn) {
          if (agent.revision !== turn.expectedRevision)
            return { ok: false, error: "stale_revision", agent };
          // Another run's turn still holds it: that turn's edits come first.
          if (holder.active && holder.runId !== turn.runId)
            return { ok: false, error: "agent_turn" };
        } else if (holder.active) return { ok: false, error: "agent_turn" };
        const key = draftKeyOf(location, agent.id);
        await ensureBaseline(tx, key, agent, author.userId);
        const done = await fn(tx, agent);
        // Rolls the transaction back: nothing of a refused change stays.
        if (!done.ok) throw new Refused(done.error);
        let saved = await writeDraftRow(tx, location, agent, stateOf(agent));
        // An agent's change joins its turn's revision (`recordRevision` coalesces by run).
        await recordRevision(tx, key, {
          rev: saved.revision,
          author,
          summary: done.change.summary,
          fields: [],
          state: stateOf(saved),
        });
        await auditRevised(tx, location, saved, {
          authorKind: author.kind,
          fields: [],
          ...(turn ? { runId: turn.runId } : {}),
        });
        await auditChanges(tx, location, saved, done.change.changes ?? [done.change], turn?.runId);
        // The turn holds the draft from its first change on: member edits wait for its end.
        if (turn)
          saved = await setHolder(tx, location, saved, {
            runId: turn.runId,
            teamId: turn.runTeamId,
          });
        return { ok: true, value: done.change.value, agent: saved };
      },
    );
    if (result.ok) return { ok: true, value: result.value, agent: result.agent };
    const error = result.error;
    if (error === "stale_revision") return { ok: false, error, agent: result.agent };
    return {
      ok: false,
      error: error === "agent_turn" || error === "archived" ? error : "not_found",
    };
  } catch (err) {
    if (err instanceof Refused) return { ok: false, error: err.code };
    throw err;
  }
}

/** A member's scenario change (the builder's Test section): refused while an agent turn holds it. */
export async function reviseScenarios<T>(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  userId: string,
  fn: ChangeFn<T>,
): Promise<{ ok: true; value: T; agent: AgentRecord } | { ok: false; error: ScenarioChangeError }> {
  const out = await revise(db, location, agentId, { kind: "member", userId }, undefined, fn);
  if (out.ok) return out;
  // A member's change has no rev check, so it is never stale.
  return { ok: false, error: out.error === "stale_revision" ? "not_found" : out.error };
}

/**
 * The chat agent's scenario change in its turn (KOBE-1040, `edit_agent_scenarios`): at the
 * revision it read, part of the turn's one agent revision (diff and Undo), the draft then held by
 * the turn like any agent edit. Scenarios widen nothing, so nothing waits for a confirm (AB-3).
 */
export function reviseScenariosAsAgent<T>(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  userId: string,
  turn: AgentScenarioTurn,
  fn: ChangeFn<T>,
) {
  return revise(db, location, agentId, { kind: "agent", userId, runId: turn.runId }, turn, fn);
}

/** A scenario title for a revision summary (quoted, short). */
export const quoted = (title: string) =>
  `“${title.length > 60 ? `${title.slice(0, 59)}…` : title}”`;
