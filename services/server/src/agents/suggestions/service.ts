import {
  AGENT_SUGGESTION_INTERVAL_DAYS,
  sql,
  withTeam,
  type KaijuDb,
  type KaijuTx,
} from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";
import { readSwitches } from "../../memory/switches.js";
import { readRunMemoryPlan } from "../run-memory.js";
import { readOwnItems, readOwnedAgents, readUsableNames } from "./reads.js";
import { findRepeatedSetup, offerText, type SuggestionTopicKind } from "./signal.js";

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
 *    {@link AGENT_SUGGESTION_INTERVAL_DAYS} days in any Workspace (site-wide per member);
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

interface StateRow extends Record<string, unknown> {
  opted_out: boolean;
  recent: boolean;
}

/**
 * The member's state row, read under a per-member lock held to the end of the transaction (the row
 * may not exist yet, so a row lock alone would not do): one offer per interval, even racing.
 */
async function lockState(tx: KaijuTx, userId: string): Promise<StateRow | undefined> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`kaiju.agent-suggestion:${userId}`}, 0))`,
  );
  const res = await tx.execute<StateRow>(sql`
    SELECT opted_out_at IS NOT NULL AS opted_out,
           (last_offered_at IS NOT NULL
             AND last_offered_at > now() - make_interval(days => ${AGENT_SUGGESTION_INTERVAL_DAYS}))
             AS recent
      FROM agent_suggestion_state WHERE user_id = ${userId} FOR UPDATE`);
  return res.rows[0];
}

/** Steps 1–4 for one run; on an offer records it (throttle and audit) in the same transaction. */
export async function checkAgentSuggestion(
  db: KaijuDb,
  actor: SuggestionActor,
  runId: string,
): Promise<CheckResult> {
  return withTeam(db, actor.teamId, async (tx): Promise<CheckResult> => {
    if (!(await interactiveRun(tx, actor, runId)))
      return { offer: null, reason: "run_not_eligible" };
    const plan = await readRunMemoryPlan(tx, { teamId: actor.teamId, runId });
    if (plan.setting === "off" || !plan.policy) return { offer: null, reason: "memory_off" };
    const switches = await readSwitches(tx, actor.teamId);
    if (!switches.memory.scopes.user) return { offer: null, reason: "memory_off" };
    const state = await lockState(tx, actor.userId);
    if (state?.opted_out) return { offer: null, reason: "opted_out" };
    if (state?.recent) return { offer: null, reason: "offered_recently" };
    const setup = findRepeatedSetup(
      await readOwnItems(tx, actor.teamId, actor.userId),
      await readUsableNames(tx, actor.teamId, actor.userId),
      await readOwnedAgents(tx, actor.teamId, actor.userId),
    );
    if (setup === null) return { offer: null, reason: "no_signal" };
    await tx.execute(sql`
      INSERT INTO agent_suggestion_state (user_id, last_offered_at, updated_at)
      VALUES (${actor.userId}, now(), now())
      ON CONFLICT (user_id) DO UPDATE SET last_offered_at = now(), updated_at = now()`);
    await recordAudit(tx, {
      actor: { kind: "user", id: actor.userId },
      action: "agent.suggestion.offered",
      teamId: actor.teamId,
      target: { topicKind: setup.topicKind, itemCount: setup.itemIds.length, runId },
    });
    return {
      offer: {
        text: offerText(setup.topic),
        topic: setup.topic,
        topicKind: setup.topicKind,
        itemIds: setup.itemIds,
      },
    };
  });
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
  return withTeam(db, actor.teamId, async (tx): Promise<AnswerResult> => {
    const offered = await tx.execute<{ n: number }>(sql`
      SELECT 1 AS n FROM agent_suggestion_state
       WHERE user_id = ${actor.userId} AND last_offered_at IS NOT NULL FOR UPDATE`);
    if (offered.rows.length === 0) return { ok: false, code: "no_offer" };
    const notes =
      answer === "build"
        ? (await readOwnItems(tx, actor.teamId, actor.userId, itemIds)).map((i) => i.statement)
        : [];
    if (answer === "never")
      await tx.execute(sql`
        UPDATE agent_suggestion_state SET opted_out_at = now(), updated_at = now()
         WHERE user_id = ${actor.userId}`);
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
  const res = await db.execute<{ opted_out: boolean }>(sql`
    SELECT opted_out_at IS NOT NULL AS opted_out FROM agent_suggestion_state
     WHERE user_id = ${userId}`);
  return res.rows[0]?.opted_out !== true;
}

/** The My memory switch **Suggest agents from my memory**; audited when it changes. */
export async function writeSuggestionSetting(
  db: KaijuDb,
  actor: SuggestionActor,
  enabled: boolean,
): Promise<boolean> {
  return withTeam(db, actor.teamId, async (tx) => {
    const before = await lockState(tx, actor.userId);
    const changed = (before?.opted_out ?? false) === enabled;
    await tx.execute(sql`
      INSERT INTO agent_suggestion_state (user_id, opted_out_at, updated_at)
      VALUES (${actor.userId}, ${enabled ? null : sql`now()`}, now())
      ON CONFLICT (user_id) DO UPDATE
        SET opted_out_at = ${
          enabled ? null : sql`COALESCE(agent_suggestion_state.opted_out_at, now())`
        },
            updated_at = now()`);
    if (changed)
      await recordAudit(tx, {
        actor: { kind: "user", id: actor.userId },
        action: "agent.suggestion.answered",
        teamId: actor.teamId,
        target: { answer: enabled ? "turned_on" : "turned_off", via: "settings" },
      });
    return enabled;
  });
}
