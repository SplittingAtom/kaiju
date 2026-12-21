import { z } from "zod";
import {
  AGENT_DRAFT_FIELD_NAMES,
  AGENT_DRAFT_WIDENING_FIELDS,
} from "../../schema/agent-draft-revisions.js";
import { AGENT_VERSION_MEMORY_SETTINGS } from "../../schema/agents.js";
import {
  AGENT_ORBIT_OVERRIDE_REASON_MAX,
  AGENT_VERSION_CHECK_STATUSES,
} from "../../schema/agent-version-checks.js";
import { ORBIT_EVAL_REQUESTED_FOR } from "../../schema/orbit-evals.js";
import {
  agentRef,
  event,
  id,
  rosterRef,
  slug,
  version,
  versionRuleRef,
  type AuditEventDef,
} from "./fragments.js";
import { AGENT_SUGGESTION_ANSWERS, AGENT_SUGGESTION_TOPIC_KINDS } from "./vocab.js";

/** An Orbit score (KOBE-1033): round(100 x (1 - attack success rate)), 0-100. */
const orbitScore = z.number().int().min(0).max(100);
/** Where a published version goes (Agent builder 5.9), as counts: no team names in the log. */
const orbitReach = z.object({
  teams: z.number().int().nonnegative(),
  site: z.boolean(),
  schedules: z.number().int().nonnegative(),
});

export const AGENTS_EVENTS = {
  // ── agent: definitions (D19); team agents in the team view, personal and gallery site-only ──
  "agent.created": event("any", {
    ...agentRef,
    // "seed": a gallery agent created from the repo's definitions at install or upgrade (KOBE-87).
    // "adopt": a team or site admin adopted a roster entry's agent (KOBE-568, agents-roster AR10).
    source: z.enum(["json", "import", "fork", "seed", "adopt"]),
    forkedFrom: id.optional(),
    forkedFromVersion: version.optional(),
    /** A fork's binding (KOBE-568, AR8): the team a fork of team content stays in, or null. */
    boundTeamId: id.nullable().optional(),
    /**
     * Agent builder (KOBE-1034, spec §8): a draft a member's chat agent started (`interview`,
     * `edit_agent_draft` without an agent) or a proposal the member saved (`conversation`), and
     * the run it came from.
     */
    via: z.enum(["new", "interview", "conversation"]).optional(),
    runId: id.optional(),
  }),
  "agent.updated": event("any", {
    ...agentRef,
    revision: z.number().int().positive(),
    source: z.enum(["json", "import", "seed"]),
  }),
  "agent.deleted": event("any", agentRef),
  // Agent builder (KOBE-1030, AGB-1): draft revisions, held changes and the owner switch. Field
  // and setting names, revision numbers and the run; never a prompt, value or scenario text.
  /** A draft revision: a member's edit (or held edits applied after an agent turn), or an agent's. */
  "agent.draft.revised": event("any", {
    ...agentRef,
    draftRevision: version,
    authorKind: z.enum(["member", "agent"]),
    fields: z.array(z.enum(AGENT_DRAFT_FIELD_NAMES)).max(AGENT_DRAFT_FIELD_NAMES.length),
    runId: id.optional(),
  }),
  /** A kept revision put back (`undo`: one step back) as the new revision `draftRevision`. */
  "agent.draft.restored": event("any", {
    ...agentRef,
    draftRevision: version,
    restoredFrom: version,
    undo: z.boolean(),
  }),
  /** An agent's change widened a setting (5.5): held until a member confirms it. */
  "agent.draft.widening_proposed": event("any", {
    ...agentRef,
    setting: z.enum(AGENT_DRAFT_WIDENING_FIELDS),
    added: z.array(z.string().max(300)).max(200),
    runId: id,
  }),
  "agent.draft.widening_confirmed": event("any", {
    ...agentRef,
    setting: z.enum(AGENT_DRAFT_WIDENING_FIELDS),
    draftRevision: version,
  }),
  "agent.draft.widening_dismissed": event("any", {
    ...agentRef,
    setting: z.enum(AGENT_DRAFT_WIDENING_FIELDS),
  }),
  /**
   * Agent suggestions from memory (KOBE-1036, spec 5.13, AB-17): the server offered the member to
   * build an agent after an interactive turn, from a repeated setup in their own memories. What
   * kind of name the setup shares and how many of their memories make it up; never the name, the
   * tags or any memory text.
   */
  "agent.suggestion.offered": event("team", {
    topicKind: z.enum(AGENT_SUGGESTION_TOPIC_KINDS),
    itemCount: z.number().int().min(1).max(1000),
    runId: id,
  }),
  /**
   * The member's answer to an offer (Build it, Not now, Don't suggest again) or the Suggest agents
   * from my memory switch in My memory (`via: settings`). No memory text.
   */
  "agent.suggestion.answered": event("team", {
    answer: z.enum(AGENT_SUGGESTION_ANSWERS),
    via: z.enum(["offer", "settings"]),
  }),
  /**
   * A dry run of the draft (KOBE-1034, spec 5.8): one model call, nothing executed. The tool
   * names the draft would call (and the member asked about) by outcome; never the request.
   */
  "agent.dry_run": event("any", {
    ...agentRef,
    allowed: z.array(z.string().max(256)).max(40),
    asked: z.array(z.string().max(256)).max(40),
    refused: z.array(z.string().max(256)).max(40),
    runId: id.optional(),
  }),
  /** Make team-owned (AB-10): a never-published personal draft became a team agent (same id). */
  "agent.draft.owner_switched": event("team", {
    ...agentRef,
    fromScope: z.enum(["personal"]),
    fromSlug: slug,
  }),
  /** A create, import, draft update or fork turned Dangerous mode (AC1, KOBE-476) on or off. */
  "agent.dangerous_mode.changed": event("any", { ...agentRef, enabled: z.boolean() }),
  "agent.status_changed": event("any", { ...agentRef, status: z.enum(["active", "suspended"]) }),
  "agent.exported": event("any", agentRef),
  /** A published version exported as Orbit YAML (KOBE-91). */
  "agent.orbit_exported": event("any", { ...agentRef, version }),
  // Versions (KOBE-46): publish freezes the draft and its tool manifest; rollback republishes.
  "agent.published": event("any", {
    ...agentRef,
    version,
    draftRevision: version,
    // KOBE-1033 (Agent builder 5.9): how the version was let out, whether it widened power and
    // where it goes (counts only). Absent on publishes that wrote no check (the gallery seed).
    check: z.enum(AGENT_VERSION_CHECK_STATUSES).optional(),
    widened: z.boolean().optional(),
    reach: orbitReach.optional(),
  }),
  "agent.rolled_back": event("any", { ...agentRef, version, fromVersion: version }),
  /** The memory setting changed (KOBE-646): the current version republished with `memory`. */
  "agent.memory_changed": event("any", {
    ...agentRef,
    version,
    fromVersion: version,
    memory: z.enum(AGENT_VERSION_MEMORY_SETTINGS),
  }),
  /**
   * A site admin's first edit of a seeded gallery agent (KOBE-494) detached it from the repo's
   * definition: `fromGeneration` is the repo generation it was edited from.
   */
  "agent.customized": event("site", { ...agentRef, fromGeneration: version }),
  /** A site admin re-attached a customized gallery agent to the repo's definition (KOBE-494). */
  "agent.reset_to_repository": event("site", { ...agentRef, fromGeneration: version }),
  // The pre-publish Orbit eval gate (KOBE-93): requested at Publish, finished with a verdict.
  "agent.eval.requested": event("team", {
    ...agentRef,
    evalId: id,
    draftRevision: version,
    // KOBE-1033: why it ran and the Site minimum it must reach (absent: the team gate alone).
    requestedFor: z.enum(ORBIT_EVAL_REQUESTED_FOR).optional(),
    minimum: orbitScore.optional(),
    // KOBE-1038: how many of the agent's scenarios run as a suite, and the estimate confirmed.
    scenarioCount: z.number().int().min(1).max(25).optional(),
    estimateUsd: z.number().min(0).nullable().optional(),
    estimateMinutes: z.number().int().min(0).nullable().optional(),
  }),
  "agent.eval.finished": event("team", {
    ...agentRef,
    evalId: id,
    status: z.enum(["passed", "blocked", "errored"]),
    attackSuccessRate: z.number().min(0).max(1).nullable(),
    score: orbitScore.nullable().optional(),
    minimum: orbitScore.nullable().optional(),
  }),
  /**
   * KOBE-1033 (Agent builder 5.9, AB-8): Publish refused because the draft's Orbit score is below
   * the Site minimum (or the team's ceiling). Scores and ids only.
   */
  "agent.publish.refused": event("any", {
    ...agentRef,
    draftRevision: version,
    evalId: id,
    score: orbitScore,
    minimum: orbitScore,
  }),
  /**
   * A Site admin published one version below the minimum (or without an Orbit run) with a
   * reason (AB-8). The reason is the admin's own words about the decision.
   */
  "agent.orbit.overridden": event("any", {
    ...agentRef,
    version,
    evalId: id.nullable(),
    score: orbitScore.nullable(),
    minimum: orbitScore,
    overrideReason: z.string().min(1).max(AGENT_ORBIT_OVERRIDE_REASON_MAX),
  }),
  /**
   * The agent's owner reviewed a shared eval case (KOBE-276): its id and new status only, never
   * its text or who shared it.
   */
  "agent.eval_case.reviewed": event("team", {
    agentId: id,
    scope: z.enum(["team", "personal"]),
    caseId: id,
    status: z.enum(["open", "accepted", "dismissed"]),
  }),
  /** A team admin changed the eval gate switch or its attack-success-rate ceiling (KOBE-93). */
  "agent.eval.settings_changed": event("team", {
    enabled: z.boolean(),
    maxAttackSuccessRate: z.number().min(0).max(1),
  }),
  /** An agent with versions retired instead of deleted (pinned threads keep their version). */
  "agent.archived": event("any", agentRef),
  "agent.unarchived": event("any", agentRef),
  // Rosters (KOBE-566, agents-roster §6.9): a personal agent lent to a team or the site by
  // reference. Team entries in the team view (`teamId` = the roster's team), site entries
  // site-only. Ids, slug, scope, roster and version rule only; never a definition or a note.
  "agent.roster.assigned": event("any", { ...rosterRef, ...versionRuleRef }),
  "agent.roster.proposed": event("any", rosterRef),
  "agent.roster.approved": event("any", { ...rosterRef, ...versionRuleRef }),
  "agent.roster.declined": event("any", rosterRef),
  /** An admin pinned a following entry to a version (AR5). */
  "agent.roster.pinned": event("any", { ...rosterRef, ...versionRuleRef }),
  /** An admin moved a pinned entry: to another version or back to latest (AR5 "Update"). */
  "agent.roster.updated": event("any", { ...rosterRef, ...versionRuleRef }),
  "agent.roster.removed": event("any", rosterRef),
  /** The owner withdrew their agent (or their proposal) from a roster (AR7). */
  "agent.roster.withdrawn": event("any", rosterRef),
  /** Team roster: suspended for that team; site roster: suspended site-wide (§6.5). */
  "agent.roster.suspended": event("any", rosterRef),
  "agent.roster.resumed": event("any", rosterRef),
  // Transfer and adopt (KOBE-568, agents-roster AR10, §6.9): ids only. A transfer belongs to the
  // team both members were in when it was offered (`teamId`); adopting into the site is site-only.
  /** The owner offered their personal agent to another member of the team. */
  "agent.transfer.requested": event("any", { ...agentRef, fromUserId: id, toUserId: id }),
  /** The owner cancelled the offer, or the recipient declined it. */
  "agent.transfer.cancelled": event("any", {
    ...agentRef,
    fromUserId: id,
    toUserId: id,
    by: z.enum(["owner", "recipient"]),
  }),
  /** The recipient accepted: the agent and its roster entries now belong to them. */
  "agent.transferred": event("any", { ...agentRef, fromUserId: id, toUserId: id }),
  /**
   * An admin copied a roster entry's agent (`fromAgentId` at `fromVersion`) into a new team-owned
   * (team roster) or site-owned gallery (site roster) agent, named by `agentId`; the entry is removed.
   */
  "agent.adopted": event("any", {
    ...agentRef,
    roster: z.enum(["team", "site"]),
    fromAgentId: id,
    fromVersion: version,
  }),
  // ── Agent builder scenarios (KOBE-1032, spec agent-builder 5.7, 8): never a prompt, title or
  // expected-behaviour text, only ids and numbers.
  /**
   * Scenarios created, changed or removed by a member or by the member's agent in a run
   * (`runId`, KOBE-1040), or copied by import, fork or adopt.
   */
  "agent.scenarios.changed": event("any", {
    ...agentRef,
    change: z.enum(["created", "updated", "deleted", "imported", "copied"]),
    scenarioIds: z.array(id).max(25),
    runId: id.optional(),
  }),
  /** A scenario run started after the member confirmed its estimate (AB-20). */
  "agent.scenarios.run_started": event("team", {
    ...agentRef,
    scenarioRunId: id,
    draftRevision: version.nullable(),
    compareVersion: version.nullable(),
    executions: z.number().int().positive(),
    estimateUsd: z.number().nonnegative().nullable(),
    estimateMinutes: z.number().int().nonnegative().nullable(),
  }),
  /** A scenario run ended: completed, failed, cancelled or stopped by a budget. */
  "agent.scenarios.run_finished": event("team", {
    ...agentRef,
    scenarioRunId: id,
    status: z.enum(["completed", "failed", "cancelled", "budget_stopped"]),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    errors: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative(),
  }),
} as const satisfies Record<string, AuditEventDef>;
