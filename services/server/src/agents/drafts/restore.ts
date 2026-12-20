import { changedDraftFields, isDangerousMode } from "@kaiju/agent-file";
import type { KaijuDb } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { auditDangerousChange, auditTeam, type AgentLocation, type AgentRecord } from "../store.js";
import { draftKeyOf } from "./keys.js";
import {
  ensureBaseline,
  listRevisions,
  recordRevision,
  restoreScenarios,
  revisionState,
  scenarioSnapshot,
  scenariosDiffer,
  type RevisionRow,
} from "./revisions.js";
import { auditRevised, withDraft, type DraftResult } from "./service.js";
import { writeDraftRow } from "./write.js";

/**
 * Undo and restore of an agent draft (KOBE-1030, Agent builder 5.2): put back the state of a kept
 * revision (frontmatter, memory, prompt, and its scenario set, KOBE-1032) as a new member revision (`restored_from` names the one
 * put back), under the caller's `If-Match`. Undo goes back one step from what is shown: the
 * revision before the newest one, or, when the newest one is itself a restore, the revision before
 * the one it put back, so repeated Undos walk back through the history. Refused while an agent turn
 * holds the draft; Dangerous mode is put back only by someone who may set it (AC1).
 */

export type RestoreResult = DraftResult<{ agent: AgentRecord; restoredFrom: number }>;

/** The revision Undo goes back to, or null. */
export function undoTarget(revisions: readonly RevisionRow[]): RevisionRow | null {
  const [head] = revisions;
  if (!head) return null;
  const shown = head.restoredFrom ?? head.rev;
  return revisions.find((r) => r.rev < shown) ?? null;
}

/** The change an Undo to `target` takes back: the oldest kept revision after it. */
const undone = (target: RevisionRow, revisions: readonly RevisionRow[]) =>
  revisions.filter((r) => r.rev > target.rev).at(-1);

export interface RestoreInput {
  readonly userId: string;
  readonly expectedRevision: number;
  /** AC1: whether the caller may set Dangerous mode (team or site admin). */
  readonly mayDangerous: boolean;
}

function restore(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  input: RestoreInput,
  to: number | "undo",
): Promise<RestoreResult> {
  return withDraft(db, location, agentId, async (tx, agent, turn): Promise<RestoreResult> => {
    if (agent.archivedAt) return { ok: false, error: "archived" };
    if (turn.active) return { ok: false, error: "agent_turn" };
    if (agent.revision !== input.expectedRevision)
      return { ok: false, error: "stale_revision", agent };
    const key = draftKeyOf(location, agent.id);
    await ensureBaseline(tx, key, agent, input.userId);
    const revisions = await listRevisions(tx, key);
    const target =
      to === "undo" ? undoTarget(revisions) : (revisions.find((r) => r.rev === to) ?? null);
    if (!target)
      return { ok: false, error: to === "undo" ? "nothing_to_undo" : "no_such_revision" };
    const state = await revisionState(tx, key, target);
    const wasDangerous = isDangerousMode(agent.frontmatter);
    if (isDangerousMode(state.frontmatter) && !wasDangerous && !input.mayDangerous)
      return { ok: false, error: "dangerous_forbidden" };
    const fields = changedDraftFields(
      { frontmatter: agent.frontmatter, prompt: agent.prompt, memory: agent.draftMemory },
      state,
    );
    // The scenarios the revision kept come back with it (spec 11 choice 2, KOBE-1032).
    const scenariosChanged = scenariosDiffer(await scenarioSnapshot(tx, key), target.scenarios);
    if (scenariosChanged) await restoreScenarios(tx, key, target, input.userId);
    const next = await writeDraftRow(tx, location, agent, state);
    const summary =
      to === "undo"
        ? `Undid: ${undone(target, revisions)?.summary ?? "a change"}`
        : `Restored revision ${target.rev}`;
    await recordRevision(tx, key, {
      rev: next.revision,
      author: { kind: "member", userId: input.userId },
      summary,
      fields,
      state,
      restoredFrom: target.rev,
    });
    await auditDangerousChange(tx, location, next, wasDangerous, state);
    await recordAudit(tx, {
      action: "agent.draft.restored",
      teamId: auditTeam(location),
      target: {
        agentId: next.id,
        scope: location.scope,
        slug: next.slug,
        draftRevision: next.revision,
        restoredFrom: target.rev,
        undo: to === "undo",
      },
    });
    await auditRevised(tx, location, next, { authorKind: "member", fields });
    return { ok: true, agent: next, restoredFrom: target.rev };
  });
}

/** Undo: back to the revision before the one shown. */
export const undoAgentDraft = (
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  input: RestoreInput,
) => restore(db, location, agentId, input, "undo");

/** Restore: back to revision `to`, while it is kept. */
export const restoreAgentDraft = (
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  input: RestoreInput,
  to: number,
) => restore(db, location, agentId, input, to);
