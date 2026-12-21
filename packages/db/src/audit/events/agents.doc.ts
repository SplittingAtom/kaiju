import type { AuditEventDoc } from "./fragments.js";
import type { AGENTS_EVENTS } from "./agents.js";

/**
 * The docs/audit-log.md rows of the agents area's events (KOBE-815), in name order; the table is
 * generated from these (`pnpm --filter @kaiju/db audit:doc`). Add an event's row here in name order.
 */
export const AGENTS_EVENT_DOCS = {
  "agent.adopted": {
    fields:
      "`agentId` (the new agent), `scope` (team, gallery), `slug`, `roster` (team, site), `fromAgentId`, `fromVersion`",
    when: "A team admin (team roster) or site admin (site roster) copied the entry's published version into a team-owned or site-owned agent; the entry is removed (`agent.roster.removed`)",
  },
  "agent.archived": {
    fields: "`agentId`, `scope`, `slug`",
    when: "A published agent deleted: archived instead, its versions stay pinned",
  },
  "agent.created": {
    fields:
      "`agentId`, `scope`, `slug`, `source` (json, import, fork, seed, adopt), `forkedFrom?`, `forkedFromVersion?`, `boundTeamId?` (fork: the team a fork of team content is bound to, or null; KOBE-568), `via?` (new, interview, conversation: started from a conversation, KOBE-1034), `runId?`",
    when: "Agent created, imported from a file, forked (always a personal agent since KOBE-568), or adopted",
  },
  "agent.customized": {
    fields: "`agentId`, `scope` (gallery), `slug`, `fromGeneration`",
    when: "A site admin's first draft save or publish of a seeded gallery agent detached it from the repository definition; the seed skips it from now on (KOBE-494)",
  },
  "agent.dangerous_mode.changed": {
    fields: "`agentId`, `scope`, `slug`, `enabled`",
    when: "A create, import, draft update or fork turned the admin-only Dangerous approval mode on or off (AC1, KOBE-476)",
  },
  "agent.deleted": {
    fields: "`agentId`, `scope`, `slug`",
    when: "Never-published agent deleted (a published one is archived)",
  },
  "agent.draft.owner_switched": {
    fields: "`agentId`, `scope` (team), `slug`, `fromScope` (personal), `fromSlug`",
    when: "Make team-owned: a never-published personal draft moved to the team with its revisions and held changes, keeping its id (Agent builder AGB-1, KOBE-1030)",
  },
  "agent.draft.restored": {
    fields: "`agentId`, `scope`, `slug`, `draftRevision`, `restoredFrom`, `undo`",
    when: "A kept draft revision put back as a new revision, by Undo (`undo: true`) or a restore (KOBE-1030)",
  },
  "agent.draft.revised": {
    fields:
      "`agentId`, `scope`, `slug`, `draftRevision`, `authorKind` (member, agent), `fields`, `runId?`",
    when: "A draft revision: a member's edit, held edits applied after an agent turn, or an agent's change in a run (`runId`); field names only, never values (KOBE-1030)",
  },
  "agent.draft.widening_confirmed": {
    fields: "`agentId`, `scope`, `slug`, `setting`, `draftRevision`",
    when: "A member confirmed an agent's pending widening change, applied as a member revision (KOBE-1030)",
  },
  "agent.draft.widening_dismissed": {
    fields: "`agentId`, `scope`, `slug`, `setting`",
    when: "A member dismissed an agent's pending widening change (KOBE-1030)",
  },
  "agent.draft.widening_proposed": {
    fields: "`agentId`, `scope`, `slug`, `setting`, `added`, `runId`",
    when: "An agent's draft change widened tools, connectors, approval mode or memory: held until a member confirms it (KOBE-1030)",
  },
  "agent.dry_run": {
    fields: "`agentId`, `scope`, `slug`, `allowed`, `asked`, `refused` (tool names), `runId?`",
    when: "A dry run of an agent draft: the tools it would call for a sample request by policy outcome, none run; never the request (Agent builder, KOBE-1034)",
  },
  "agent.eval.finished": {
    fields:
      "`agentId`, `scope`, `slug`, `evalId`, `status` (passed, blocked, errored), `attackSuccessRate`; since KOBE-1033 `score`, `minimum`",
    when: "The eval ended: passed (then published), blocked above the threshold, or errored (fail closed)",
  },
  "agent.eval.requested": {
    fields:
      "`agentId`, `scope`, `slug`, `evalId`, `draftRevision`; since KOBE-1033 `requestedFor` (publish, assign, manual), `minimum`; since KOBE-1038 `scenarioCount?` (the agent's scenarios run as a suite), `estimateUsd`, `estimateMinutes` (the estimate the member confirmed)",
    when: "An Orbit eval started: Publish needed it (the team's gate, or the Site gate for a widening or a team or site reach), or an assignment of an unchecked version (KOBE-93, KOBE-1033)",
  },
  "agent.eval.settings_changed": {
    fields: "`enabled`, `maxAttackSuccessRate`",
    when: "A team admin changed the eval gate switch or its threshold (KOBE-93)",
  },
  "agent.eval_case.reviewed": {
    fields: "`agentId`, `scope`, `caseId`, `status` (open, accepted, dismissed)",
    when: "The agent's owner reviewed a shared eval case (KOBE-276); never its text or who shared it",
  },
  "agent.exported": { fields: "`agentId`, `scope`, `slug`", when: "Agent file downloaded" },
  "agent.memory_changed": {
    fields: "`agentId`, `scope`, `slug`, `version`, `fromVersion`, `memory`",
    when: "The memory setting changed (KOBE-646): the current version republished as a new version with `memory` = `all`, `notes_only` or `off`",
  },
  "agent.orbit.overridden": {
    fields: "`agentId`, `scope`, `slug`, `version`, `evalId`, `score`, `minimum`, `overrideReason`",
    when: "A Site admin published one agent version below the Site minimum Orbit score, or without an Orbit run, with a reason (KOBE-1033)",
  },
  "agent.orbit_exported": {
    fields: "`agentId`, `scope`, `slug`, `version`",
    when: "Published version downloaded as Orbit YAML (KOBE-91)",
  },
  "agent.publish.refused": {
    fields: "`agentId`, `scope`, `slug`, `draftRevision`, `evalId`, `score`, `minimum`",
    when: "Publish refused: the draft's Orbit score is below the Site minimum or the team's ceiling (KOBE-1033)",
  },
  "agent.published": {
    fields:
      "`agentId`, `scope`, `slug`, `version`, `draftRevision`; since KOBE-1033 `check` (passed, not_evaluated, overridden), `widened`, `reach` (counts of teams, site, schedules)",
    when: "Draft published as a new immutable version with a frozen tool manifest (D19)",
  },
  "agent.reset_to_repository": {
    fields: "`agentId`, `scope` (gallery), `slug`, `fromGeneration`",
    when: "A site admin reset a customized gallery agent to the repository definition; the seed publishes that definition as a new version (KOBE-494)",
  },
  "agent.rolled_back": {
    fields: "`agentId`, `scope`, `slug`, `version`, `fromVersion`",
    when: "An older version republished as the new current version",
  },
  "agent.roster.approved": {
    fields:
      "`agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion`",
    when: "A team or site admin approved a proposal",
  },
  "agent.roster.assigned": {
    fields:
      "`agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion`",
    when: "A personal agent put on the team roster directly (by its owner with `team.agents.build`, or by a Contributor adding someone else's site-assigned agent) or on the site roster (by its owner, a site admin) (KOBE-566)",
  },
  "agent.roster.declined": {
    fields: "`agentId`, `scope`, `slug`, `roster` (team, site)",
    when: "A team or site admin declined a proposal (the note is not recorded)",
  },
  "agent.roster.pinned": {
    fields:
      "`agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion`",
    when: "An admin pinned a roster entry to a published version",
  },
  "agent.roster.proposed": {
    fields: "`agentId`, `scope`, `slug`, `roster` (team, site)",
    when: "A member proposed their agent to the team or site roster",
  },
  "agent.roster.removed": {
    fields: "`agentId`, `scope`, `slug`, `roster` (team, site)",
    when: "An admin removed an entry from the roster, or adopted it (followed by `agent.adopted`); the row stays as `removed`",
  },
  "agent.roster.resumed": {
    fields: "`agentId`, `scope`, `slug`, `roster` (team, site)",
    when: "A roster suspension (`agent.roster.suspended`) was lifted",
  },
  "agent.roster.suspended": {
    fields: "`agentId`, `scope`, `slug`, `roster` (team, site)",
    when: "Team roster: a team admin suspended a team entry, site entry or gallery agent for the team (its `team_agent_suspensions` row; the entry stays active); site roster: suspended site-wide. Team-owned agents and the Inventory API log `agent.status_changed`",
  },
  "agent.roster.updated": {
    fields:
      "`agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion`",
    when: "An admin moved a pinned entry to another version or back to latest",
  },
  "agent.roster.withdrawn": {
    fields: "`agentId`, `scope`, `slug`, `roster` (team, site)",
    when: "The owner withdrew their agent or proposal from a roster",
  },
  "agent.scenarios.changed": {
    fields:
      "`agentId`, `scope`, `slug`, `change` (created, updated, deleted, imported, copied), `scenarioIds`, `runId` (when the member's agent made the change in a conversation)",
    when: "An agent's test scenarios were created, edited or removed (by a member, or by their agent with edit_agent_scenarios, KOBE-1040), or copied by an import, fork or adopt (KOBE-1032); never their text",
  },
  "agent.scenarios.run_finished": {
    fields:
      "`agentId`, `scope`, `slug`, `scenarioRunId`, `status` (completed, failed, cancelled, budget_stopped), `passed`, `failed`, `errors`, `costUsd`",
    when: "A scenario run ended (KOBE-1032)",
  },
  "agent.scenarios.run_started": {
    fields:
      "`agentId`, `scope`, `slug`, `scenarioRunId`, `draftRevision`, `compareVersion`, `executions`, `estimateUsd`, `estimateMinutes`",
    when: "A member confirmed a scenario run's estimate and it started (KOBE-1032); billed to them in this Workspace",
  },
  "agent.status_changed": {
    fields: "`agentId`, `scope`, `slug`, `status`",
    when: "Suspended or reactivated",
  },
  "agent.suggestion.answered": {
    fields:
      "`answer` (build, not_now, never, turned_on, turned_off), `via` (offer, settings: the Suggest agents from my memory switch)",
    when: "A member answered an agent suggestion (Build it, Not now, Don't suggest again) or changed the switch in My memory; no memory text (KOBE-1036)",
  },
  "agent.suggestion.offered": {
    fields:
      "`topicKind` (skill, connector, tool), `itemCount` (the member's own memories behind it), `runId`",
    when: "After an interactive turn the server offered the member to build an agent from a repeated setup in their own memories; never the name, tags or memory text (KOBE-1036)",
  },
  "agent.transfer.cancelled": {
    fields: "`agentId`, `scope`, `slug`, `fromUserId`, `toUserId`, `by` (owner, recipient)",
    when: "A pending transfer cancelled by the owner or declined by the recipient",
  },
  "agent.transfer.requested": {
    fields: "`agentId`, `scope`, `slug`, `fromUserId`, `toUserId`",
    when: "The owner offered their personal agent to another member of the team (`teamId` = that team; KOBE-568)",
  },
  "agent.transferred": {
    fields: "`agentId`, `scope`, `slug`, `fromUserId`, `toUserId`",
    when: "The recipient accepted: the agent, its roster entries and thread pins now belong to them (same agent id)",
  },
  "agent.unarchived": { fields: "`agentId`, `scope`, `slug`", when: "Archived agent restored" },
  "agent.updated": {
    fields: "`agentId`, `scope`, `slug`, `revision`, `source` (json, import, seed)",
    when: "Draft replaced",
  },
} satisfies Record<keyof typeof AGENTS_EVENTS, AuditEventDoc>;
