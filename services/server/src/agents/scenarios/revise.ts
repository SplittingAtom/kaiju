import type { KaijuDb, KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { draftKeyOf } from "../drafts/keys.js";
import { ensureBaseline, recordRevision, stateOf } from "../drafts/revisions.js";
import { auditRevised, withDraft, type DraftResult } from "../drafts/service.js";
import { writeDraftRow } from "../drafts/write.js";
import { auditTeam, type AgentLocation, type AgentRecord } from "../store.js";
import type { ScenarioWriteError } from "./store.js";

// A member's scenario change is a draft revision (KOBE-1032, spec agent-builder 5.2, 11 choice 2):
// under the draft's lock (AGB-1 `withDraft`), the draft's history gets its baseline first, the
// change is made, the draft's revision moves on by one (its definition unchanged), and a member
// revision records the new scenario set (`recordRevision` snapshots it) with a one-line summary,
// so Undo and restore put scenarios back and open editors hear `agent_draft.changed`. Refused
// while an agent turn holds the draft (scenarios have no held changes) and on an archived agent.

export type ScenarioChangeError = ScenarioWriteError | "agent_turn" | "archived" | "not_found";

export interface ScenarioChange<T> {
  readonly value: T;
  readonly summary: string;
  readonly change: "created" | "updated" | "deleted";
  readonly ids: readonly string[];
}

class Refused extends Error {
  constructor(readonly code: ScenarioWriteError) {
    super(code);
  }
}

export async function reviseScenarios<T>(
  db: KaijuDb,
  location: AgentLocation,
  agentId: string,
  userId: string,
  fn: (
    tx: KaijuTx,
    agent: AgentRecord,
  ) => Promise<{ ok: true; change: ScenarioChange<T> } | { ok: false; error: ScenarioWriteError }>,
): Promise<{ ok: true; value: T; agent: AgentRecord } | { ok: false; error: ScenarioChangeError }> {
  try {
    const result = await withDraft(
      db,
      location,
      agentId,
      async (tx, agent, turn): Promise<DraftResult<{ value: T; agent: AgentRecord }>> => {
        if (agent.archivedAt) return { ok: false, error: "archived" };
        if (turn.active) return { ok: false, error: "agent_turn" };
        const key = draftKeyOf(location, agent.id);
        await ensureBaseline(tx, key, agent, userId);
        const done = await fn(tx, agent);
        // Rolls the transaction back: nothing of a refused change stays.
        if (!done.ok) throw new Refused(done.error);
        const saved = await writeDraftRow(tx, location, agent, stateOf(agent));
        await recordRevision(tx, key, {
          rev: saved.revision,
          author: { kind: "member", userId },
          summary: done.change.summary,
          fields: [],
          state: stateOf(saved),
        });
        await auditRevised(tx, location, saved, { authorKind: "member", fields: [] });
        await recordAudit(tx, {
          action: "agent.scenarios.changed",
          teamId: auditTeam(location),
          target: {
            agentId: saved.id,
            scope: saved.scope,
            slug: saved.slug,
            change: done.change.change,
            scenarioIds: [...done.change.ids],
          },
        });
        return { ok: true, value: done.change.value, agent: saved };
      },
    );
    if (result.ok) return { ok: true, value: result.value, agent: result.agent };
    const error = result.error;
    return {
      ok: false,
      error: error === "agent_turn" || error === "archived" ? error : "not_found",
    };
  } catch (err) {
    if (err instanceof Refused) return { ok: false, error: err.code };
    throw err;
  }
}

/** A scenario title for a revision summary (quoted, short). */
export const quoted = (title: string) =>
  `“${title.length > 60 ? `${title.slice(0, 59)}…` : title}”`;
