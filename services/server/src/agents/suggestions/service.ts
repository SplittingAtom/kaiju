import { sql, withTeam, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { readSwitches } from "../../memory/switches.js";
import { readRunMemoryPlan } from "../run-memory.js";
import { readOwnItems, readOwnedAgents, readUsableNames } from "./reads.js";
import {
  findRepeatedSetup,
  offerText,
  type RepeatedSetup,
  type SuggestionTopicKind,
} from "./signal.js";
import { claimOffer, readState, recordAnswer, writeSetting } from "./state.js";

/**
 * Agent suggestions from the member's own memory (KOBE-1036, Agent builder AGB-7, spec 5.13,
 * AB-17). After an interactive turn ends the web asks {@link checkAgentSuggestion} about that run;
 * the server decides everything, without a model call, and the model never sees the check or the
 * offer:
 *
 * 1. the run is the member's own completed message run of a conversation they own, ended in the
 *    last {@link SUGGESTION_RUN_WINDOW_MS}: never a scheduled run, a builder test chat, a Workbench
 *    test chat, a skill eval, a scenario run or an Orbit execution;
 * 2. memory is on for it: the Site and Workspace switches give the member's own memories
 *    (`scopes.user`), and the run's agent memory setting is not **Off**;
 * 3. the member has not turned suggestions off, and was not offered one in the last
 *    `AGENT_SUGGESTION_INTERVAL_DAYS` days in any Workspace (site-wide per member; their own
 *    user-table row, `state.ts`);
 * 4. their own memories here hold a repeated setup (`signal.ts`).
 *
 * The offer names only the skill, connector or tool; the memories' ids travel with it so that
 * **Build it** ({@link answerAgentSuggestion}) can hand the member their own notes for `/agent`.
 * The audit records the kind and a count, never names, tags or memory text.
 */

/** How long after a run ends it may still be checked (the turn that just ended). */
export const SUGGESTION_RUN_WINDOW_MS = 15 * 60_000;

export interface AgentSuggestionOffer {
  readonly text: string;
  readonly topic: string;
  readonly topicKind: SuggestionTopicKind;
  readonly itemIds: readonly string[];
}

/** Why no offer was made (tests and logs; the route answers `{ offer: null }` for all). */
export type NoOfferReason =
  "run_not_eligible" | "memory_off" | "opted_out" | "offered_recently" | "no_signal";

export type CheckResult =
  | { readonly offer: AgentSuggestionOffer }
  | { readonly offer: null; readonly reason: NoOfferReason };

export interface SuggestionActor {
  readonly teamId: string;
  readonly userId: string;
}

interface RunRow extends Record<string, unknown> {
  status: string;
  kind: string;
  trigger: string;
  owner_user_id: string;
  is_test: boolean;
  skill_test: boolean;
  skill_eval: boolean;
  scheduled: boolean;
  recent: boolean;
}

/** Whether `runId` is the member's own interactive turn that just ended (step 1). */
async function interactiveRun(tx: KaijuTx, actor: SuggestionActor, runId: string) {
  const res = await tx.execute<RunRow>(sql`
    SELECT r.status, r.kind, r.trigger, t.owner_user_id, t.is_test, t.skill_test, t.skill_eval,
           (t.schedule_id IS NOT NULL) AS scheduled,
           (r.ended_at IS NOT NULL
             AND r.ended_at > now() - make_interval(secs => ${SUGGESTION_RUN_WINDOW_MS / 1000}))
             AS recent
      FROM runs r JOIN threads t ON t.team_id = r.team_id AND t.id = r.thread_id
     WHERE r.team_id = ${actor.teamId} AND r.id = ${runId} AND t.team_id = ${actor.teamId}
       AND t.deleted_at IS NULL`);
  const row = res.rows[0];
  return (
    row !== undefined &&
    row.status === "completed" &&
    row.kind === "message" &&
    row.trigger === "user" &&
    !row.scheduled &&
    !row.is_test &&
    !row.skill_test &&
    !row.skill_eval &&
    row.recent &&
    row.owner_user_id === actor.userId
  );
}

type Found = { readonly reason: NoOfferReason } | { readonly setup: RepeatedSetup };

/** Steps 1, 2 and 4 in the Workspace: the run, the memory switches and the signal. */
function findSetup(db: KaijuDb, actor: SuggestionActor, runId: string): Promise<Found> {
  return withTeam(db, actor.teamId, async (tx): Promise<Found> => {
    if (!(await interactiveRun(tx, actor, runId))) return { reason: "run_not_eligible" };
    const plan = await readRunMemoryPlan(tx, { teamId: actor.teamId, runId });
    if (plan.setting === "off" || !plan.policy) return { reason: "memory_off" };
    const switches = await readSwitches(tx, actor.teamId);
    if (!switches.memory.scopes.user) return { reason: "memory_off" };
    const setup = findRepeatedSetup(
      await readOwnItems(tx, actor.teamId, actor.userId),
      await readUsableNames(tx, actor.teamId, actor.userId),
      await readOwnedAgents(tx, actor.teamId, actor.userId),
    );
    return setup === null ? { reason: "no_signal" } : { setup };
  });
}

/**
 * Steps 1–4 for one run; on an offer records it (throttle, then audit). The member's state is a
 * user table (KOBE-1097), read and claimed in their own `withUser()` transactions around the
 * Workspace reads: step 3 first (no memory read for a member who turned suggestions off), then
 * the claim under the per-member lock re-checks it, so racing checks still make one offer.
 */
export async function checkAgentSuggestion(
  db: KaijuDb,
  actor: SuggestionActor,
  runId: string,
): Promise<CheckResult> {
  const state = await readState(db, actor.userId);
  if (state.optedOut) return { offer: null, reason: "opted_out" };
  if (state.recent) return { offer: null, reason: "offered_recently" };
  const found = await findSetup(db, actor, runId);
  if ("reason" in found) return { offer: null, reason: found.reason };
  const claim = await claimOffer(db, actor.userId);
  if (claim !== "claimed") return { offer: null, reason: claim };
  const { setup } = found;
  await withTeam(db, actor.teamId, (tx) =>
    recordAudit(tx, {
      actor: { kind: "user", id: actor.userId },
      action: "agent.suggestion.offered",
      teamId: actor.teamId,
      target: { topicKind: setup.topicKind, itemCount: setup.itemIds.length, runId },
    }),
  );
  return {
    offer: {
      text: offerText(setup.topic),
      topic: setup.topic,
      topicKind: setup.topicKind,
      itemIds: setup.itemIds,
    },
  };
}

export type SuggestionAnswer = "build" | "not_now" | "never";

export type AnswerResult =
  | { readonly ok: true; readonly notes: readonly string[] }
  | { readonly ok: false; readonly code: "no_offer" };

/**
 * The member's answer to the offer they were shown. **Build it** returns the statements of the
 * offered memories that are still the member's own active preference or convention memories here
 * (the request `/agent` starts with; nothing else is read); **Not now** only records the answer
 * (the weekly throttle already holds); **Don't suggest again** turns suggestions off.
 */
export async function answerAgentSuggestion(
  db: KaijuDb,
  actor: SuggestionActor,
  answer: SuggestionAnswer,
  itemIds: readonly string[],
): Promise<AnswerResult> {
  if (!(await recordAnswer(db, actor.userId, answer === "never")))
    return { ok: false, code: "no_offer" };
  return withTeam(db, actor.teamId, async (tx): Promise<AnswerResult> => {
    const notes =
      answer === "build"
        ? (await readOwnItems(tx, actor.teamId, actor.userId, itemIds)).map((i) => i.statement)
        : [];
    await recordAudit(tx, {
      actor: { kind: "user", id: actor.userId },
      action: "agent.suggestion.answered",
      teamId: actor.teamId,
      target: { answer, via: "offer" },
    });
    return { ok: true, notes };
  });
}

/** Whether the member gets suggestions (the My memory switch): on unless they turned it off. */
export async function readSuggestionSetting(db: KaijuDb, userId: string): Promise<boolean> {
  return !(await readState(db, userId)).optedOut;
}

/** The My memory switch **Suggest agents from my memory**; audited when it changes. */
export async function writeSuggestionSetting(
  db: KaijuDb,
  actor: SuggestionActor,
  enabled: boolean,
): Promise<boolean> {
  if (await writeSetting(db, actor.userId, enabled))
    await withTeam(db, actor.teamId, (tx) =>
      recordAudit(tx, {
        actor: { kind: "user", id: actor.userId },
        action: "agent.suggestion.answered",
        teamId: actor.teamId,
        target: { answer: enabled ? "turned_on" : "turned_off", via: "settings" },
      }),
    );
  return enabled;
}
