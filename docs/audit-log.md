# Audit log

Kaiju keeps one site-wide, append-only audit log in Postgres (spec D6, D31; KOBE-15). Site
admins (Owner, Admin) read all of it; team admins read their team's events. Each event records
metadata only: who did what, to which object, when, and from where. Secrets, tokens, passwords,
prompts and message text are never recorded.

## What is guaranteed

| Property                       | How                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Action and event agree         | `audit()` takes the transaction that performs the action. Both commit or both roll back. An invalid event (unknown action, a field outside the allowlist, wrong team scope, no actor) throws, so the action fails as well.                                                                                 |
| Append-only for the app        | The app role holds `INSERT` and `SELECT` on `audit_log`, plus `UPDATE` on `ip`, `user_agent` and `pii_salt` only, for their erasure (tenancy registry, applied by the migration runner). `DELETE` and `TRUNCATE` fail with `permission denied`.                                                            |
| Append-only for the owner      | Triggers refuse `DELETE` and `TRUNCATE` for every role they fire for, including the schema owner, and every `UPDATE` except the erasure of the IP and user agent (see [IP and user agent](#ip-and-user-agent)).                                                                                            |
| Tampering is detectable        | Every row carries `seq` (gapless from 1), `prev_hash` and `hash = sha256(audit_log_canonical(row))`, where the canonical text includes `prev_hash` and a salted commitment to the IP and user agent (not the values). The `BEFORE INSERT` trigger assigns them under a transaction-scoped advisory lock.   |
| Team events stay in team       | Inside `withTeam()`, an event can only be recorded for the active team (or for no team). The trigger enforces this.                                                                                                                                                                                        |
| Heads leave the box            | Every server replica logs the chain head (`seq`, `hash`, and a MAC under a key derived from the auth secret) at startup and every 5 minutes, after verifying the rows appended since its previous head. See [Anchoring the chain](#anchoring-the-chain).                                                   |
| Bounded unauthenticated writes | Failed sign-ins, 2FA challenges and reset requests are aggregated: per action, method and account (or "no account") and 5-minute window, the first is recorded as itself and the rest become one `auth.attempts.summarized` row. A flood from rotating addresses adds at most two rows per key and window. |
| Bounded lock waits             | An audited transaction without its own `lock_timeout` gets 5 s for the chain lock. When it expires the action rolls back and the API answers 503 `audit_busy` (retryable).                                                                                                                                 |

A superuser, or the owner after it drops the triggers, can still change rows. The chain makes that
visible. `verifyAuditChain()` (or `GET /v1/site/audit/integrity`) recomputes every hash and
reports the first row that was edited (`hash_mismatch`), removed (`gap`) or re-chained
(`prev_hash_mismatch`), whose IP or user agent doesn't match its commitment (`pii_mismatch`), or,
for rows chained before the v2 upgrade, that doesn't match the upgrade seal (`seal_mismatch`), and
a second upgrade seal (`extra_seal`). The chain can't reveal two things on its own: a rewrite of every row from
some point onwards, and the removal of the newest rows. To catch those, compare the reported `head`
(`seq`, `hash`) with a copy kept outside the database. Audit export and SIEM forwarding (KOBE-19, see
[Export and forwarding](#export-and-forwarding)) are the intended places to keep that copy; forwarded
events carry `hash` and `prev_hash`. The server log carries the head as well (see
[Anchoring the chain](#anchoring-the-chain)).

Why a hash chain and not only a sequence: a sequence shows that rows are missing, but it can't show
that a row was edited, and Postgres sequences leave gaps after rollbacks. The chained `seq` here is
gapless because it is assigned under the lock, not taken from a sequence.

**Throughput:** appends are serialized until commit. Make `audit()` the last write of a transaction
and keep audited transactions short. Appends need `READ COMMITTED`, the default. Under
`REPEATABLE READ` a stale chain head makes the insert fail with a duplicate `seq`; it never forks
the chain.

## Record format

One row per event. The fields are stable, so export (CSV/JSONL) and SIEM forwarding (syslog/OTLP)
can map them one to one:

| Field               | Type        | Meaning                                                                                                                        |
| ------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `seq`               | bigint      | Chain position and keyset cursor; gapless, increasing in commit order                                                          |
| `id`                | uuid        | Stable event id (for de-duplicating in a SIEM)                                                                                 |
| `at`                | timestamptz | Assigned by the database under the chain lock; never decreases along `seq`                                                     |
| `team_id`           | uuid / null | The team the event belongs to (team audit view); null for site-level events                                                    |
| `actor_kind`        | enum        | `user`, `agent` or `system`                                                                                                    |
| `actor_id`          | uuid / null | User or agent id; null for `system` and for unauthenticated attempts (failed sign-in, reset request)                           |
| `action`            | text        | Dotted event name from the taxonomy below                                                                                      |
| `category`          | text        | First segment of `action` (generated column, indexed with `seq` for category filters)                                          |
| `target`            | jsonb       | The action's allowlisted fields (below); ≤ 4 KB                                                                                |
| `ip`                | inet / null | Client address of the request (X-Forwarded-For via the trusted proxies, as for rate limits); erased after the retention period |
| `user_agent`        | text / null | Client user agent, control characters removed, ≤ 256 characters; erased with `ip`                                              |
| `prev_hash`, `hash` | hex text    | The hash chain                                                                                                                 |
| `hash_version`      | null / 2    | null: chained before the v2 upgrade (hash covers the raw IP and user agent); 2: hash covers `pii_commitment`                   |
| `pii_salt`          | hex / null  | Random salt of the commitment; erased with `ip` and `user_agent` (not returned by the read APIs)                               |
| `pii_commitment`    | hex / null  | `sha256` over the salt, the row id, the IP and the user agent; null when the row had neither (kept forever)                    |

The read APIs also return the actor's current name and email when the actor is a user. Users are
never deleted.

## Team scoping

`audit_log` is site-wide (§5.4 marks it †) and has a nullable `team_id` column. It has no RLS.
The team view is `listTeamAuditEvents(tx, query)`, called inside `withTeam()`. The team is not a
parameter: the query matches `team_id` against the transaction's `kobe.team_id`, the setting team
RLS uses. Outside `withTeam` it returns nothing, and a `teamId` in the query is ignored. A
cross-team probe test checks each team's view against the table. It is the only way the team route
reads the log.
The alternative, a separate team table behind RLS, was rejected for three reasons:

- An event about a team is often an site-level act. Team creation, break-glass and legal hold
  are done by site admins. Site admins need these events in their log, and team admins need
  them in theirs. A second table would mean writing every such event twice, in two chains.
- Team RLS would hide team events from the site log. Site admins don't run inside a team
  context.
- The table holds no team content, only allowlisted metadata. So a missed filter would show
  metadata, not threads.

The team view also leaves out `ip`, `user_agent`, `prev_hash` and `hash`. The first two are
personal data of site admins and other members; the chain fields are for site admins
verifying it. Every team-scoped action requires `teamId` (enforced by `audit()`).

## Event taxonomy and field allowlist

The source of truth is `AUDIT_EVENTS` in `packages/db/src/audit/events.ts`, assembled from one
file per area in `packages/db/src/audit/events/`. Each target is a
strict zod object, and unknown keys are rejected. The table below is generated (KOBE-815) from
each area's rows in `events/<area>.doc.ts`, sorted by action: edit a row there, never here, and run
`pnpm --filter @kaiju/db build && pnpm --filter @kaiju/db audit:doc`. A unit test fails if the table
is stale, or if a field name suggests content or credentials. Scope `site` means no team.
Scope `team` means the team view shows the event. Scope `any` means team for team agents and
site for personal and gallery agents.

**Historical names (KOBE-255).** Before the scope was renamed from "install" to "site", four
actions were recorded under other names: `install.settings.updated` (now `site.settings.updated`),
`identity.install_role.granted` / `.revoked` (now `identity.site_role.granted` / `.revoked`) and
`memory.install_settings_changed` (now `memory.site_settings_changed`). Rows recorded before the
upgrade keep their names: the hash chain covers them and they are never rewritten. Filtering by
either name (or by category `site` or `install`) returns both; exports and forwarding send each
row's stored name, so a SIEM rule keyed on an old name should match the new one too. Payload
values follow since KOBE-256: new `policy.rule.*`, `models.budget.*` and `run.budget_stopped`
events say `scope: "site"`; rows recorded before say `scope: "install"` and keep it (same meaning).

**Names before the Kaiju rename (KOBE-826).** The built-in connectors were `kobe` and `kobe-git`
before the upgrade that renamed them (migration `0260_kaiju_builtin_connector`), so rows recorded
before it name their tools `mcp__kobe__…` and `mcp__kobe_git__…` (or `mcp__kobe_builtin__…`), the
Kaiju settings `kobe_mcp_mode`, `kobe_reads_per_minute` and `kobe_writes_per_hour`, and the
Kaiju admin deny codes `kobe_admin_write`, `kobe_admin_not_allowed` and
`kobe_admin_rate_limited`. Those rows keep their names. The site and team audit views show
today's name next to each (`mcp__kobe__docs_index (before the rename; now
mcp__kaiju__docs_index)`), from the API's `renamedToolSegments` (the segments the upgrade renamed;
empty when it renamed nothing). Exports and forwarding send the stored names. Audit action names
such as `mcp.kobe.team_level_changed` and `skill.kobe.published` are not renamed.

<!-- audit-events:start: generated from packages/db/src/audit/events/*.doc.ts by `pnpm --filter @kaiju/db audit:doc`; do not edit by hand -->
<!-- prettier-ignore-start -->

| Action | Scope | Target fields (allowlist) | Recorded when |
| --- | --- | --- | --- |
| `agent.adopted` | any | `agentId` (the new agent), `scope` (team, gallery), `slug`, `roster` (team, site), `fromAgentId`, `fromVersion` | A team admin (team roster) or site admin (site roster) copied the entry's published version into a team-owned or site-owned agent; the entry is removed (`agent.roster.removed`) |
| `agent.archived` | any | `agentId`, `scope`, `slug` | A published agent deleted: archived instead, its versions stay pinned |
| `agent.created` | any | `agentId`, `scope`, `slug`, `source` (json, import, fork, seed, adopt), `forkedFrom?`, `forkedFromVersion?`, `boundTeamId?` (fork: the team a fork of team content is bound to, or null; KOBE-568), `via?` (new, interview, conversation: started from a conversation, KOBE-1034), `runId?` | Agent created, imported from a file, forked (always a personal agent since KOBE-568), or adopted |
| `agent.customized` | site | `agentId`, `scope` (gallery), `slug`, `fromGeneration` | A site admin's first draft save or publish of a seeded gallery agent detached it from the repository definition; the seed skips it from now on (KOBE-494) |
| `agent.dangerous_mode.changed` | any | `agentId`, `scope`, `slug`, `enabled` | A create, import, draft update or fork turned the admin-only Dangerous approval mode on or off (AC1, KOBE-476) |
| `agent.deleted` | any | `agentId`, `scope`, `slug` | Never-published agent deleted (a published one is archived) |
| `agent.draft.owner_switched` | team | `agentId`, `scope` (team), `slug`, `fromScope` (personal), `fromSlug` | Make team-owned: a never-published personal draft moved to the team with its revisions and held changes, keeping its id (Agent builder AGB-1, KOBE-1030) |
| `agent.draft.restored` | any | `agentId`, `scope`, `slug`, `draftRevision`, `restoredFrom`, `undo` | A kept draft revision put back as a new revision, by Undo (`undo: true`) or a restore (KOBE-1030) |
| `agent.draft.revised` | any | `agentId`, `scope`, `slug`, `draftRevision`, `authorKind` (member, agent), `fields`, `runId?` | A draft revision: a member's edit, held edits applied after an agent turn, or an agent's change in a run (`runId`); field names only, never values (KOBE-1030) |
| `agent.draft.widening_confirmed` | any | `agentId`, `scope`, `slug`, `setting`, `draftRevision` | A member confirmed an agent's pending widening change, applied as a member revision (KOBE-1030) |
| `agent.draft.widening_dismissed` | any | `agentId`, `scope`, `slug`, `setting` | A member dismissed an agent's pending widening change (KOBE-1030) |
| `agent.draft.widening_proposed` | any | `agentId`, `scope`, `slug`, `setting`, `added`, `runId` | An agent's draft change widened tools, connectors, approval mode or memory: held until a member confirms it (KOBE-1030) |
| `agent.dry_run` | any | `agentId`, `scope`, `slug`, `allowed`, `asked`, `refused` (tool names), `runId?` | A dry run of an agent draft: the tools it would call for a sample request by policy outcome, none run; never the request (Agent builder, KOBE-1034) |
| `agent.eval.finished` | team | `agentId`, `scope`, `slug`, `evalId`, `status` (passed, blocked, errored), `attackSuccessRate`; since KOBE-1033 `score`, `minimum` | The eval ended: passed (then published), blocked above the threshold, or errored (fail closed) |
| `agent.eval.requested` | team | `agentId`, `scope`, `slug`, `evalId`, `draftRevision`; since KOBE-1033 `requestedFor` (publish, assign, manual), `minimum`; since KOBE-1038 `scenarioCount?` (the agent's scenarios run as a suite), `estimateUsd`, `estimateMinutes` (the estimate the member confirmed) | An Orbit eval started: Publish needed it (the team's gate, or the Site gate for a widening or a team or site reach), or an assignment of an unchecked version (KOBE-93, KOBE-1033) |
| `agent.eval.settings_changed` | team | `enabled`, `maxAttackSuccessRate` | A team admin changed the eval gate switch or its threshold (KOBE-93) |
| `agent.eval_case.reviewed` | team | `agentId`, `scope`, `caseId`, `status` (open, accepted, dismissed) | The agent's owner reviewed a shared eval case (KOBE-276); never its text or who shared it |
| `agent.exported` | any | `agentId`, `scope`, `slug` | Agent file downloaded |
| `agent.memory_changed` | any | `agentId`, `scope`, `slug`, `version`, `fromVersion`, `memory` | The memory setting changed (KOBE-646): the current version republished as a new version with `memory` = `all`, `notes_only` or `off` |
| `agent.orbit.overridden` | any | `agentId`, `scope`, `slug`, `version`, `evalId`, `score`, `minimum`, `overrideReason` | A Site admin published one agent version below the Site minimum Orbit score, or without an Orbit run, with a reason (KOBE-1033) |
| `agent.orbit_exported` | any | `agentId`, `scope`, `slug`, `version` | Published version downloaded as Orbit YAML (KOBE-91) |
| `agent.publish.refused` | any | `agentId`, `scope`, `slug`, `draftRevision`, `evalId`, `score`, `minimum` | Publish refused: the draft's Orbit score is below the Site minimum or the team's ceiling (KOBE-1033) |
| `agent.published` | any | `agentId`, `scope`, `slug`, `version`, `draftRevision`; since KOBE-1033 `check` (passed, not_evaluated, overridden), `widened`, `reach` (counts of teams, site, schedules) | Draft published as a new immutable version with a frozen tool manifest (D19) |
| `agent.reset_to_repository` | site | `agentId`, `scope` (gallery), `slug`, `fromGeneration` | A site admin reset a customized gallery agent to the repository definition; the seed publishes that definition as a new version (KOBE-494) |
| `agent.rolled_back` | any | `agentId`, `scope`, `slug`, `version`, `fromVersion` | An older version republished as the new current version |
| `agent.roster.approved` | any | `agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion` | A team or site admin approved a proposal |
| `agent.roster.assigned` | any | `agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion` | A personal agent put on the team roster directly (by its owner with `team.agents.build`, or by a Contributor adding someone else's site-assigned agent) or on the site roster (by its owner, a site admin) (KOBE-566) |
| `agent.roster.declined` | any | `agentId`, `scope`, `slug`, `roster` (team, site) | A team or site admin declined a proposal (the note is not recorded) |
| `agent.roster.pinned` | any | `agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion` | An admin pinned a roster entry to a published version |
| `agent.roster.proposed` | any | `agentId`, `scope`, `slug`, `roster` (team, site) | A member proposed their agent to the team or site roster |
| `agent.roster.removed` | any | `agentId`, `scope`, `slug`, `roster` (team, site) | An admin removed an entry from the roster, or adopted it (followed by `agent.adopted`); the row stays as `removed` |
| `agent.roster.resumed` | any | `agentId`, `scope`, `slug`, `roster` (team, site) | A roster suspension (`agent.roster.suspended`) was lifted |
| `agent.roster.suspended` | any | `agentId`, `scope`, `slug`, `roster` (team, site) | Team roster: a team admin suspended a team entry, site entry or gallery agent for the team (its `team_agent_suspensions` row; the entry stays active); site roster: suspended site-wide. Team-owned agents and the Inventory API log `agent.status_changed` |
| `agent.roster.updated` | any | `agentId`, `scope`, `slug`, `roster` (team, site), `versionRule` (latest, pinned), `pinnedVersion` | An admin moved a pinned entry to another version or back to latest |
| `agent.roster.withdrawn` | any | `agentId`, `scope`, `slug`, `roster` (team, site) | The owner withdrew their agent or proposal from a roster |
| `agent.scenarios.changed` | any | `agentId`, `scope`, `slug`, `change` (created, updated, deleted, imported, copied), `scenarioIds`, `runId` (when the member's agent made the change in a conversation) | An agent's test scenarios were created, edited or removed (by a member, or by their agent with edit_agent_scenarios, KOBE-1040), or copied by an import, fork or adopt (KOBE-1032); never their text |
| `agent.scenarios.run_finished` | team | `agentId`, `scope`, `slug`, `scenarioRunId`, `status` (completed, failed, cancelled, budget_stopped), `passed`, `failed`, `errors`, `costUsd` | A scenario run ended (KOBE-1032) |
| `agent.scenarios.run_started` | team | `agentId`, `scope`, `slug`, `scenarioRunId`, `draftRevision`, `compareVersion`, `executions`, `estimateUsd`, `estimateMinutes` | A member confirmed a scenario run's estimate and it started (KOBE-1032); billed to them in this Workspace |
| `agent.status_changed` | any | `agentId`, `scope`, `slug`, `status` | Suspended or reactivated |
| `agent.suggestion.answered` | team | `answer` (build, not_now, never, turned_on, turned_off), `via` (offer, settings: the Suggest agents from my memory switch) | A member answered an agent suggestion (Build it, Not now, Don't suggest again) or changed the switch in My memory; no memory text (KOBE-1036) |
| `agent.suggestion.offered` | team | `topicKind` (skill, connector, tool), `itemCount` (the member's own memories behind it), `runId` | After an interactive turn the server offered the member to build an agent from a repeated setup in their own memories; never the name, tags or memory text (KOBE-1036) |
| `agent.transfer.cancelled` | any | `agentId`, `scope`, `slug`, `fromUserId`, `toUserId`, `by` (owner, recipient) | A pending transfer cancelled by the owner or declined by the recipient |
| `agent.transfer.requested` | any | `agentId`, `scope`, `slug`, `fromUserId`, `toUserId` | The owner offered their personal agent to another member of the team (`teamId` = that team; KOBE-568) |
| `agent.transferred` | any | `agentId`, `scope`, `slug`, `fromUserId`, `toUserId` | The recipient accepted: the agent, its roster entries and thread pins now belong to them (same agent id) |
| `agent.unarchived` | any | `agentId`, `scope`, `slug` | Archived agent restored |
| `agent.updated` | any | `agentId`, `scope`, `slug`, `revision`, `source` (json, import, seed) | Draft replaced |
| `agent_question.resolved` | team | `questionId`, `runId`, `threadId`, `status` (answered, skipped, timed_out, declined, replied, cancelled), `answeredBy` (member, timeout, run_ended, kaiju), `reason?` (unattended, limit, secret_question, busy, disabled), `decidedBy?`, `questions`, `answered?`, `suppressed?` | An agent's question card (`ask_user`, KOBE-1169) ended: the member answered, skipped or replied in the conversation, it timed out, the run ended, or Kaiju declined it (throttled per run and reason). Status and counts only, never the prompts or the answers |
| `approval.consumed` | team | `approvalId`, `runId`, `toolCallId`, `tool`, `enforcementPoint` (mcp_proxy, server) | The MCP proxy verified the signed approval and used it, once (system) |
| `approval.decided` | team | `approvalId`, `runId`, `toolCallId`, `tool`, `decision` (allow, deny), `remember`, `ruleId?`, `approveAll?` | The run's user allowed or denied it; `remember` wrote an allow rule (`ruleId`, also `policy.rule.created`) |
| `approval.expired` | team | `approvalId`, `runId`, `toolCallId`, `tool`, `cause` (ttl, run_cancelled, run_interrupted, budget_exhausted, run_failed) | A pending approval ended undecided: 1 h TTL (the run fails) or its run ended (system) |
| `approval.rejected` | team | `runId`, `toolCallId`, `tool`, `reason`, `enforcementPoint` (mcp_proxy, server), `approvalId?`, `suppressed?` | A call needing approval was refused: at the MCP proxy (no/tampered/replayed/expired/used approval) or at the server (replayed tool call id, per-run approval or event cap) (system; throttled per tool call and reason, `suppressed` counts repeats) |
| `approval.requested` | team | `approvalId`, `runId`, `threadId`, `toolCallId`, `tool`, `risk`, `userId` | A tool call waits for its user's approval (D29; system) |
| `audit.chain.upgraded` | site | `throughSeq`, `rows`, `seal` | Written once by the server after the chain v2 upgrade, on a site that had audit rows: the seal over every v1 row (system) |
| `audit.exported` | any | `format` (csv, jsonl), `from?`, `to?`, `rows`, `complete`, `filtered?` | An admin downloaded the log (KOBE-19). Site admins: site scope; team admins: recorded in their team. `complete` false when the download broke off; `filtered` true when the view's filters or search narrowed it (KOBE-972; which ones is not recorded) |
| `audit.pii_erased` | site | `rows`, `olderThanHours` | The sweep erased the IP and user agent of rows past the retention period (system; counts only, nothing about holds) |
| `auth.attempts.summarized` | site | `of`, `method?`, `userId?`, `suppressed`, `distinctIps`, `from`, `to` | The other attempts of one key in a 5-minute window, summarized (system) |
| `auth.passkey.added` | site | — | Passkey registered |
| `auth.passkey.removed` | site | `passkeyId?` | Passkey deleted |
| `auth.password.changed` | site | — | Password change |
| `auth.password.reset` | site | `userId` | Reset completed |
| `auth.password.reset_requested` | site | `userId` | Reset requested for an existing, active account (actor null; aggregated) |
| `auth.session.revoked` | site | `which` (one, others, all) | The user revokes sessions |
| `auth.sign_in.failed` | site | `method`, `reason` (error code), `userId?` | First failed sign-in step per key and window (aggregated); `userId` only if the email names an account |
| `auth.sign_in.succeeded` | site | `method` (password, totp, backup_code, passkey, invitation, sso), `mfa?` (SSO: the claim value that proved MFA, e.g. `acrs:c1`) | A session is created |
| `auth.sign_in.throttled` | site | `userId`, `until` | An account passed 10 failed password or second-factor attempts in 15 minutes (all addresses together) and gets one attempt a minute until `until`; once per window (actor null; KOBE-812) |
| `auth.sign_in.two_factor_required` | site | `method` | Password accepted, TOTP still outstanding (aggregated) |
| `auth.sign_out` | site | — | Sign-out |
| `auth.two_factor.backup_codes_regenerated` | site | — | New backup codes |
| `auth.two_factor.disabled` | site | — | 2FA turned off |
| `auth.two_factor.enabled` | site | — | TOTP enrollment verified |
| `egress.ceiling.added` | site | `domain` | Custom domain added to the egress ceiling (KOBE-38) |
| `egress.ceiling.changed` | site | `domain`, `inCeiling` | A preset or custom domain put into or taken out of the ceiling |
| `egress.ceiling.internal_changed` | site | `domain`, `internal` | A site admin marked a ceiling pattern internal (same cluster: its hosts may reach the site's internal targets) or cleared it (KOBE-602, EA4) |
| `egress.ceiling.removed` | site | `domain` | Custom domain deleted; every team's enablement of it went with it |
| `egress.connection` | team | `userId`, `sandboxId`, `domain?`, `port?`, `outcome`, `reason?`, `aggregated?`, `upgraded?`, `repository?`, `gitService?` (upload-pack, receive-pack), `connections`, `bytesUp`, `bytesDown`, `from`, `to` | Sandbox connections through the egress proxy, aggregated per key and window (system; see below); git fetches and pushes to a connected organization carry the repository and service (KOBE-763) |
| `egress.domain.disabled` | team | `domain`, `headersRemoved?` | Team admin disabled it |
| `egress.domain.enabled` | team | `domain` | Team admin enabled a ceiling domain for the team's sandboxes |
| `egress.git_push` | team | `userId`, `sandboxId`, `connectionId?`, `domain`, `repository`, `outcome`, `reason?`, `refs?` (`ref`, `change`: create, update, delete), `refsTruncated?`, `status?`, `bytesUp` | A git push from a sandbox through the egress proxy to a connected organization, allowed or refused (`reason`: the server's decision code or the proxy's); refs read from the push's command list, never the pack; never a credential (system; KOBE-763) |
| `egress.header.cleared` | team | `domain` | Team admin removed a domain's injected headers |
| `egress.header.set` | team | `domain`, `headerNames` | Team admin set or replaced the injected headers of an enabled domain (KOBE-39): names only, never values |
| `egress.request.created` | team | `requestId`, `domain`, `pattern`, `threadId?`, `notified`, `scope?` (team, site), `internal?` | A member asked to enable a blocked domain (KOBE-39); `scope` team: the team's admins decide, site: outside the ceiling or an internal address, the site admins decide (KOBE-602); thread id only, never a URL or prompt |
| `egress.request.decided` | team | `requestId`, `pattern`, `requested?`, `decision` (approved, denied), `requests`, `enabled`, `by?` (team_admin, site_admin), `internal?`, `cause?` (workspace_deletion) | A team or site admin approved (enabling the pattern; a site admin also adds it to the ceiling, `requested` naming the request's own pattern when another was chosen) or denied a request; every pending request the pattern covers is settled (KOBE-602). `cause` workspace_deletion (system): the Workspace's deletion was approved and its open requests closed as denied; the request row's `decided_by` is then the approving site admin, who did not decide it (KOBE-790) |
| `egress.site_connection` | site | `job`, `domain?`, `port?`, `outcome`, `reason?`, `aggregated?`, `connections`, `bytesUp`, `bytesDown`, `from`, `to` | The server's own site-job connections through the egress proxy (`skill-mirror`: the catalog's git mirror; `skill-import`: governed imports; `skill-repos`: checks of the Skills Repos, KOBE-1188; `model-prices`: the models.dev price list, KOBE-977), aggregated like `egress.connection`; never a token (system; KOBE-343) |
| `git.branch.created` | team | `connectionId`, `agentId?`, `host`, `organization`, `repository`, `hostRepoId`, `callDigest` | An agent created a branch with the git host tool `git_create_branch` (KOBE-762); the member is the actor, run and tool call in `viaAgent`. Never the branch name |
| `git.comment.created` | team | `connectionId`, `agentId?`, `host`, `organization`, `repository`, `hostRepoId`, `callDigest`, `on`, `number`, `hostId`, `url?` | An agent commented on an issue or pull request with `git_comment` (KOBE-762). Never the comment text |
| `git.connection.created` | team | `connectionId`, `provider`, `host`, `organization`, `credentialKind`, `accessLevel`, `excessPermissions` | A Workspace admin connected an organization on a git host after the credential passed its test (KOBE-760). Never records the credential or its hint |
| `git.connection.credential_replaced` | team | `connectionId`, `credentialKind`, `previousCredentialKind` | A Workspace admin replaced a git connection's credential after the new one passed its test; the old one is deleted. Never records either |
| `git.connection.expiry_notified` | team | `connectionId`, `expiresAt`, `notified` | A git connection's access token lapses within 14 days: its Workspace admins were emailed once for that credential (system) |
| `git.connection.removed` | team | `connectionId`, `provider`, `host`, `organization`, `repositories` | A Workspace admin disconnected a git organization; the credential was deleted, nothing on the host changed, `repositories` repository records were kept without a connection |
| `git.connection.test_failed` | team | `connectionId?`, `stage` (`test`, `create`, `replace`, `check`), `provider`, `host`, `organization`, `failure`, `reason?` | A git connection test failed: a test without saving, a refused create or credential replacement, or a Check now. Codes only, never the host's answer |
| `git.connection.updated` | team | `connectionId`, `fields`, `accessLevel?`, `previousAccessLevel?` | A Workspace admin changed a git connection's settings (access level, repository defaults, push limit, direct commits, agents, display name) |
| `git.issue.created` | team | `connectionId`, `agentId?`, `host`, `organization`, `repository`, `hostRepoId`, `callDigest`, `number?`, `hostId`, `url?` | An agent created an issue with `git_create_issue` (KOBE-762). Never the title or text |
| `git.project.conversion_abandoned` | team | `conversionId`, `projectId`, `leftOnHost`, `repositoryId?` | The project's owner or a Workspace admin abandoned a failed Convert to repo; the project stays an ordinary project and a repository created for it stays on the host (`leftOnHost`), listed in the Git section (KOBE-765) |
| `git.project.conversion_failed` | team | `conversionId`, `projectId`, `step` (`create`, `push`, `finish`), `failure`, `attempts`, `repositoryCreated` | A Convert to repo step failed (system); the project stays an ordinary project until it is retried or abandoned. Codes only, never the host's answer |
| `git.project.conversion_requested` | team | `conversionId`, `projectId`, `connectionId`, `provider`, `host`, `organization`, `visibility`, `carryHistory`, `useExisting` | The project's owner or a Workspace admin started converting a project to a Repo (KOBE-765). Never the project's or repository's name |
| `git.project.conversion_retried` | team | `conversionId`, `projectId`, `step` | The project's owner or a Workspace admin retried a failed Convert to repo; it resumes at `step` |
| `git.project.converted` | team | `conversionId`, `projectId`, `connectionId?`, `repositoryId`, `hostRepoId`, `commits`, `headSha`, `attempts` | Convert to repo finished (system, on behalf of the requester): the project's commits are on the host's default branch and the project is now a Repo linked to the repository record |
| `git.pull_request.opened` | team | `connectionId`, `agentId?`, `host`, `organization`, `repository`, `hostRepoId`, `callDigest`, `number?`, `hostId`, `url?` | An agent opened a pull request with `git_open_pull_request` (KOBE-762). Never the title, text or branch names |
| `git.repo.commit_attempted` | team | `projectId`, `repositoryId`, `connectionId`, `mode` (`pull_request`, `direct`), `commitSha` | Kaiju is about to push a member's commit to a Repo (written before the push, so a push whose outcome Kaiju could not record is still on record by its commit id) (KOBE-767) |
| `git.repo.commit_failed` | team | `projectId`, `repositoryId`, `connectionId`, `mode` (`pull_request`, `direct`), `failure` | A commit to a Repo from Kaiju's commit flow was refused, by Kaiju (a name the host would refuse, storage, a file changed on the host since the member's copy) or by the git host (the default branch moved, a hook or size limit, the repository gone); nothing changed (KOBE-767) |
| `git.repo.committed` | team | `projectId`, `repositoryId`, `connectionId`, `hostRepoId`, `mode` (`pull_request`, `direct`), `commitSha`, `number?`, `url?`, `opened?`, `fallback`, `kobeCommitId?` | A member's commit to a Repo (Commit dialog, or an agent's `commit_project` with run and tool call in `viaAgent`) became a git commit on the host: a branch with a pull request opened or added to, or straight to the default branch where the connection allows it (`fallback`: the host protected it, so a pull request was opened) (KOBE-767). Never the message, paths or branch name |
| `git.repo.detached` | team | `repositoryId`, `projectId`, `commitId` | A Workspace admin turned a Repo back into an ordinary project: one commit of the mirrored files starts its Kaiju history again; the repository stays on the host (KOBE-766) |
| `git.repo.host_state_changed` | team | `repositoryId`, `projectId`, `hostRepoId`, `from`, `to` (`active`, `archived`, `deleted`, `unreachable`) | A Repo mirror refresh (system) saw the repository archived on the host, or deleted (several "not found" answers in a row: also when the credential no longer sees it), or its connection removed: the Repo is read-only from its last mirror; `active` again lifts it (KOBE-766) |
| `git.repo.mirror_updated` | team | `repositoryId`, `projectId`, `commitId`, `headSha`, `added`, `modified`, `deleted`, `fileCount`, `skipped`, `prunedCommitId?`, `sweptCommits?` | A Repo mirror refresh (system) wrote the host's new files on the default branch into the Repo as one commit; `skipped` counts symlinks and submodules left out; `prunedCommitId` is the previous mirror commit it dropped (KOBE-766); `sweptCommits` counts older commits written since the conversion that no working copy needed any more (KOBE-767). Never paths or messages |
| `git.repo.relinked` | team | `repositoryId`, `projectId`, `previousRepositoryId`, `connectionId`, `hostRepoId` | A Workspace admin linked a Repo to another repository of a connected organization (or the same one again, after a reconnect); the next refresh mirrors it (KOBE-766) |
| `git.repository.created` | team | `connectionId`, `agentId?`, `host`, `organization`, `repository`, `hostRepoId`, `callDigest`, `hostId`, `visibility` (`private`, `internal`, `public` if the host made it so), `url?` | An agent created a repository with `git_create_repository` (KOBE-762); Kaiju also records it among the Workspace's repositories |
| `git.settings.updated` | team | `setting` (`commit_email`), `value`, `previous` (`member` or `noreply`) | A Workspace admin changed the Workspace's git settings: the author email of commits made in sandboxes, the member's Kaiju email or the no-reply form (KOBE-761) |
| `git.write.attempted` | team | `connectionId`, `agentId?`, `host`, `organization`, `repository`, `callDigest`, `tool` | Kaiju is about to send a git host tool write (KOBE-762); committed first, so a repeat of the same call that finds no completion reports the outcome unknown instead of acting again |
| `git.write.failed` | team | `connectionId`, `agentId?`, `host`, `organization`, `repository`, `callDigest`, `tool`, `failure` | The git host refused a git host tool write for certain, so nothing was created; `failure` is the error code (KOBE-762) |
| `governance.break_glass.approved` | team | as requested, but `expiresAt`, `selfApproved` and `teamAdmins` (0 = no team admin could be told) instead of `durationMinutes` | A second site admin approved (or a single-admin site self-approved, flagged) |
| `governance.break_glass.denied` | team | `grantId`, `recipients` | Another site admin denied the request |
| `governance.break_glass.expired` | team | `grantId`, `wasActive`, `recipients`, `teamAdmins?` | The window ended, or the request lapsed undecided after 24 h (system) |
| `governance.break_glass.notification_failed` | team | `grantId`, `recipientUserId`, `event`, `attempts` | A queued break-glass email gave up after its retries (system) |
| `governance.break_glass.read` | team | `grantId`, `object` (thread_list, thread, thread_entries), `threadId?` | **Every** read under a grant, in the read's own transaction (actor: the requesting admin). Under legal hold no event names the subject or thread |
| `governance.break_glass.requested` | team | `grantId`, `scope` (team, user, thread), `subjectUserId?`, `threadId?`, `legalHold`, `durationMinutes`, `recipients` | A site admin requested break-glass access to the team (D10; the reason stays in the grant) |
| `governance.break_glass.revoked` | team | `grantId`, `wasActive`, `reason?` (workspace_deletion), `recipients`, `teamAdmins?` | Withdrawn while pending, or revoked during the window; `reason: workspace_deletion` (system): the Workspace's deletion ended it (KOBE-796) |
| `governance.legal_hold.denied` | site | `holdId` | Another site admin turned the request down |
| `governance.legal_hold.placed` | site | as requested, plus `selfApproved` | A second site admin placed it (a single-admin site self-approved, flagged): purges of the data are suspended |
| `governance.legal_hold.release_denied` | site | `holdId` | Another site admin turned the release down |
| `governance.legal_hold.release_requested` | site | `holdId` | A site admin asked to release an active hold (it stays in force) |
| `governance.legal_hold.release_withdrawn` | site | `holdId` | The release requester withdrew it |
| `governance.legal_hold.released` | site | as requested, plus `selfApproved` | A second site admin approved the release (single-admin site: flagged): purges may resume |
| `governance.legal_hold.requested` | site | `holdId` | A site admin asked for a legal hold on a team or on one user's data in it (D18; the id only, see below) |
| `governance.legal_hold.withdrawn` | site | `holdId` | The requester withdrew it while pending |
| `governance.site_break_glass.approved` | site | as requested, but `expiresAt`, `selfApproved` and `teamAdmins` instead of `durationMinutes` | A second site admin approved (or a single-admin site self-approved, flagged) |
| `governance.site_break_glass.denied` | site | `grantId`, `recipients` | Another site admin denied the request |
| `governance.site_break_glass.expired` | site | `grantId`, `wasActive`, `recipients`, `teamAdmins?` | The window ended, or the request lapsed undecided after 24 h (system) |
| `governance.site_break_glass.notification_failed` | site | `grantId`, `recipientUserId`, `event`, `attempts` | A queued Site break-glass email gave up after its retries (system) |
| `governance.site_break_glass.read` | any | `grantId`, `object` (portable_items, portable_item), `itemId?`, `subjectUserId?`, `workspaces?` (Site row) | **Every** read of the person's portable memories: one row in the Site log and one in each Workspace the person belongs to, in the read's own transaction. Under legal hold no row names the person, and Workspace rows leave out the item |
| `governance.site_break_glass.requested` | site | `grantId`, `subjectUserId?` (left out under legal hold), `legalHold`, `durationMinutes`, `recipients` | A site admin asked to read one person's portable memories (KOBE-648, SM28; the reason stays in the grant) |
| `governance.site_break_glass.revoked` | site | `grantId`, `wasActive`, `reason?` (workspace_deletion), `recipients`, `teamAdmins?` | Withdrawn while pending, or revoked during the window; `reason: workspace_deletion` (system): the Workspace's deletion ended it (KOBE-796) |
| `governance.site_legal_hold.denied` | site | `holdId` | Another site admin turned the request down |
| `governance.site_legal_hold.placed` | site | as requested, plus `selfApproved` | A second site admin placed it (single-admin site: flagged): every delete of Site memory items and versions is refused |
| `governance.site_legal_hold.release_denied` | site | `holdId` | Another site admin turned the release down |
| `governance.site_legal_hold.release_requested` | site | `holdId` | A site admin asked to release an active Site-wide hold (it stays in force) |
| `governance.site_legal_hold.release_withdrawn` | site | `holdId` | The release requester withdrew it |
| `governance.site_legal_hold.released` | site | as requested, plus `selfApproved` | A second site admin approved the release (single-admin site: flagged): Site memory purges and version pruning resume |
| `governance.site_legal_hold.requested` | site | `holdId` | A site admin asked for a Site-wide legal hold on the Site's own memory (KOBE-647, SM28; the id only) |
| `governance.site_legal_hold.withdrawn` | site | `holdId` | The requester withdrew it while pending |
| `governance.workspace.deleted` | team | `rows`, `objects` | The deletion job verified the Workspace empty; its `teams` row is now the tombstone (system; KOBE-788) |
| `governance.workspace_deletion.approved` | team | `rule`, `selfApproved`, `deleteAfter` | A second site admin (rule `two_admins`; a single-admin Site self-approves, flagged) or the Site owner (`owner_only`) approved: the grace period (30 days unless shortened at the database level on a test site) runs to `deleteAfter` |
| `governance.workspace_deletion.cancelled` | team | `rule`, `cancelReason?`, `requestReason?` | A site admin cancelled the deletion during the grace period; the Workspace is active again. Keeps the cancel's reason and the request's (the row clears it) (KOBE-790) |
| `governance.workspace_deletion.denied` | team | `rule`, `requestReason?` (the request's reason, which the denial clears from the row) | Another site admin denied the request |
| `governance.workspace_deletion.halted` | team | `reason` (legal_hold, failure), `step?` | The deletion job stopped for a legal hold or a failing step (system) |
| `governance.workspace_deletion.requested` | team | `rule`, `requestReason?` | A site admin (rule `two_admins`) or the Site owner (`owner_only`) asked to delete the Workspace, with the reason they gave (KOBE-788, KOBE-790) |
| `governance.workspace_deletion.resumed` | team | `confirmed` | The deletion job went on; `confirmed` is true when it follows the renewed confirmation that a released legal hold requires (KOBE-790: also written when a person the approval rule allows gives that confirmation during the grace period) |
| `governance.workspace_deletion.started` | team | `rule` | The grace period ended and the deletion job began (system) |
| `governance.workspace_deletion.step_completed` | team | `step`, `rows`, `objects?` | One step of the deletion job finished, with its counts (system) |
| `governance.workspace_deletion.withdrawn` | team | `rule`, `requestReason?` (cleared from the row by the withdrawal) | The requester withdrew the request |
| `governance.workspace_deletion_rule.changed` | site | `rule`, `previous` (two_admins, owner_only) | The Site owner changed who may delete a Workspace (Site setting **Workspace deletion approval**) |
| `identity.invitation.accepted` | site | `invitationId`, `userId` | Account created from it (actor: the new user) |
| `identity.invitation.created` | site | `invitationId` | Site invitation sent |
| `identity.invitation.resent` | site | `invitationId` | Re-sent (new token) |
| `identity.invitation.revoked` | site | `invitationId` | Revoked |
| `identity.member.added` | team | `userId`, `role`, `via` (skill_reviewer_grant, idp, site_admin), `providerId?` | Kaiju added a Skill reviewer to the Registry team (KOBE-331, SK22), or an identity provider's access mapping granted the membership (KOBE-625), or a site admin added an existing user from the Site console (`site_admin`, KOBE-638; actor = the site admin) |
| `identity.member.removed` | team | `userId`, `role`, `via?` (skill_reviewer_grant, idp, site_admin), `providerId?` | Member removed |
| `identity.member.role_changed` | team | `userId`, `from`, `to`, `via?` (idp, site_admin), `providerId?` | Team role changed |
| `identity.member.taken_over` | team | `userId`, `providerId`, `via?` (site_admin) | A team admin (or a site admin, `via: site_admin`) took over a membership the identity provider managed; it is manual from now on (KOBE-625, SSO10) |
| `identity.ownership.transferred` | site | `fromUserId`, `toUserId` | Ownership transfer |
| `identity.scim.deactivation_refused` | site | `providerId`, `userId`, `credentialId?` | SCIM asked to deactivate the Owner or a site Admin: refused, a site admin decides (SSO8) |
| `identity.scim.group.created` | site | `providerId`, `groupId`, `credentialId?` | SCIM pushed a group |
| `identity.scim.group.deleted` | site | `providerId`, `groupId`, `credentialId?` | SCIM deleted a group; the memberships it produced are removed |
| `identity.scim.group.updated` | site | `providerId`, `groupId`, `credentialId?` | SCIM changed a group or its members |
| `identity.scim.reactivation_refused` | site | `providerId`, `userId`, `credentialId?` | SCIM asked to reactivate a user a site admin deactivated: refused, the user stays deactivated (SSO11) |
| `identity.scim.token.created` | site | `providerId`, `credentialId` | SCIM token issued (stored as a hash, shown once) |
| `identity.scim.token.revoked` | site | `providerId`, `credentialId` | SCIM token revoked |
| `identity.scim.user.created` | site | `providerId`, `userId`, `credentialId?` | SCIM created a user (system actor) |
| `identity.scim.user.deactivated` | site | `providerId`, `userId`, `credentialId?` | SCIM deactivated a user; their sessions end at once |
| `identity.scim.user.reactivated` | site | `providerId`, `userId`, `credentialId?` | SCIM reactivated a user |
| `identity.scim.user.updated` | site | `providerId`, `userId`, `credentialId?` | SCIM changed a user |
| `identity.setup.completed` | site | `ownerUserId` | First-run setup created the Owner |
| `identity.site_grant.granted` | site | `userId`, `grant` (skill_reviewer, memory_steward), `selfGranted?` | The Owner or a Site admin gave a site grant (KOBE-331, SK22); `selfGranted`: the single admin gave it to themselves |
| `identity.site_grant.revoked` | site | `userId`, `grant` (skill_reviewer, memory_steward) | The Owner or a Site admin took a site grant (KOBE-331, SK22) |
| `identity.site_role.granted` | site | `userId`, `role` (admin) | Admin granted |
| `identity.site_role.revoked` | site | `userId`, `role` (admin) | Admin revoked |
| `identity.sso.link.created` | site | `providerId`, `userId`, `method` (jit, local_proof, admin_expected, scim) | A Kaiju user was linked to an identity at the provider |
| `identity.sso.link.removed` | site | `providerId`, `userId`, `by` (user, admin, scim), `sessionsEnded`? | Link removed; the provider's sessions of that user end |
| `identity.sso.link_expectation.withdrawn` | site | `providerId`, `userId` | An admin withdrew an expected link before it was used |
| `identity.sso.link_expected` | site | `providerId`, `userId` | An admin expects the user's next sign-in from the provider to link |
| `identity.sso.mapping.created` | site | `providerId`, `mappingId`, `teamId`, `role` | Access mapping added: a claim value grants a team role |
| `identity.sso.mapping.deleted` | site | `providerId`, `mappingId`, `teamId`, `role` | Access mapping removed |
| `identity.sso.mapping_conflict` | site | `providerId`, `teamId`, `userId`, `reason` (manual_row, last_team_admin) | A mapping could not apply: a manual membership wins, or the team would lose its last admin |
| `identity.sso.provider.created` | site | `providerId`, `slug`, `kind` (entra, oidc) | Single sign-on provider added (KOBE-625) |
| `identity.sso.provider.deleted` | site | `providerId`, `slug` | Provider deleted (only while no identity is linked) |
| `identity.sso.provider.disabled` | site | `providerId`, `slug` | Provider turned off; its sessions end |
| `identity.sso.provider.enabled` | site | `providerId`, `slug` | Provider turned on |
| `identity.sso.provider.updated` | site | `providerId`, `slug`, `sessionsEnded?` | Provider settings changed; `sessionsEnded` when the MFA rule changed and the provider's SSO sessions ended |
| `identity.sso.required.disabled` | site | `reason` (`admin`, `last_provider`, `owner_unlinked`, `break_glass`), `providerId`, `slug`, `byUserId`, `operator` | "Require single sign-on" turned off: by the Owner, by the last enabled provider being disabled or deleted (`byUserId`: the admin who did it in the console; system actor when the chart did it), by the chart leaving the Owner without an identity at an enabled provider (`owner_unlinked`, system actor), or by `kaiju sso allow-local-sign-in` (system actor, `operator`) |
| `identity.sso.required.enabled` | site | `sessionsEnded` | "Require single sign-on" turned on (KOBE-774); sessions not signed in through an identity provider end |
| `identity.team.created` | team | `slug`, `name`, `adminUserId` | Team created with its first team admin |
| `identity.team.renamed` | team | `name` | Team renamed |
| `identity.team_invitation.accepted` | team | `userId`, `role`, `invitedBy` | Invitee joined (actor: the invitee) |
| `identity.team_invitation.created` | team | `invitationId`, `role` | Team invitation sent or renewed |
| `identity.team_invitation.declined` | team | — | Invitee declined (actor: the invitee) |
| `identity.team_invitation.revoked` | team | `invitationId` | Revoked by a team admin |
| `identity.user.deactivated` | site | `userId` | Deactivation |
| `identity.user.reactivated` | site | `userId` | Reactivation |
| `mcp.app_call` | team | `connectorId`, `userId`, `tool`, `decision` (allowed, denied), `reason`, `templateSha256?`, `grantId?`, `credential?` (none, member, member_site, site; allowed calls) | An MCP App asked for a `tools/call` under the viewing member (KOBE-436): read-only, app-visible tools of its connector, and write tools a team admin granted to that app (KOBE-642, `grantId`); every decision is recorded before a call is forwarded. Never arguments, results or credentials |
| `mcp.app_card_dropped` | team | `connectorId`, `userId`, `threadId`, `tool`, `reason` (no_access, expired, too_many_cards, invalid) | A rail-launched app card that waited for a run was dropped at insertion instead of inserted (KOBE-440) |
| `mcp.app_grant.cleared` | team | `grantId`, `connectorId`, `templateUri`, `tool`, `reason` (tool_changed, tool_removed, template_changed, template_removed, connector_url_changed, connector_disabled) | An app write grant was removed without a revoke (KOBE-642): the tool was re-approved with another input schema or annotations or left the connector, the template was re-pinned or left the connector, the connector's server URL changed (system actor), or a team admin disabled the connector for the team (that admin) |
| `mcp.app_grant.granted` | team | `grantId`, `connectorId`, `name`, `templateUri`, `tool`, `annotations`, `before` (`{grantId}` or null), `after` (`{grantId}`) | A team admin let one MCP App call one write tool of its connector (KOBE-642, Team console → Connectors) |
| `mcp.app_grant.revoked` | team | `grantId`, `connectorId`, `name`, `templateUri`, `tool`, `before` (`{grantId}`), `after` (null) | A team admin took an MCP App's write grant back (KOBE-642) |
| `mcp.app_link_opened` | team | `connectorId`, `userId`, `uri`, `templateSha256`, `host`, `via` (allowlist, confirmed) | An MCP App opened a link in a new tab (`ui/open-link`, KOBE-656) after a click or key press in its frame: the origin was on the connector's link allowlist, or the member confirmed it. The destination host only, never the path or query |
| `mcp.connector.drift` | site | `connectorId`, `name`, `changed`, `added`, `removed` (tool names only), `templates` (`changed`, `added`, `removed` URIs; `invalid` URI and reason, KOBE-433), `skills?` (`changed`, `added`, `removed` skill names, KOBE-1017) | The periodic refresh found live tools differing from the pins (KOBE-102): changed and new tools are disabled until re-approved, removed ones are no longer offered. Connector skills (KOBE-1017): changed ones keep their approved version until re-approved, new ones wait for review, removed ones were confirmed gone with `skills/get`. System actor |
| `mcp.connector.drift_notified` | site | `connectorId`, `driftSeq`, `recipientId`, `emailed`, `kind?` (drift, skipped; KOBE-431) | A recipient was handled for one drift event (KOBE-103); `emailed` is false when the per-connector, per-recipient rate limit suppressed the email. Dedupe and rate-limit record. System actor |
| `mcp.connector.elicitation_set` | site | `connectorId`, `name`, `enabled` | A site admin turned a connector's "Let this connector ask members for input" switch on or off (KOBE-986); recorded only on a change |
| `mcp.connector.link_origins_set` | site | `connectorId`, `name`, `origins` | A site admin set the origins a connector's MCP Apps may open in a new tab without the member confirming (KOBE-656); recorded only on a change |
| `mcp.connector.pinned` | site | `connectorId`, `name`, `tools`, `hash`, `templates` (ui:// URI and SHA-256, KOBE-433), `excluded?` (name and reason of each tool left out, at most 100; KOBE-1013) | Kaiju probed a connector's `tools/list` and pinned every tool (SHA-256 over name, description, input schema and annotations; KOBE-101, KOBE-936), except tools with invalid `x-mcp-header` declarations, which are left out (KOBE-1013) |
| `mcp.connector.probe_credential` | site | `connectorId`, `name`, `purpose` (pin, refresh), `credential` (site_key, admin_key, admin_oauth, none), `adminId?` | Which credential probed a connector's `tools/list` (KOBE-431): its site-wide key, the own key of site admin `adminId`, that admin's own OAuth access token (`admin_oauth`, KOBE-784), or none; never a member's key, never the value. Every pin by an admin; the periodic refresh only when its choice changes |
| `mcp.connector.prompt_reviewed` | site | `connectorId`, `name`, `command` (the prompt's name), `decision` (approved, rejected), `hash` (SHA-256 of the definition) | A Site admin approved or rejected one connector prompt definition in the connector review (KOBE-988); only approved prompts can be enabled by Workspace admins |
| `mcp.connector.prompt_used` | team | `connectorId`, `name`, `command` (the prompt's name), `arguments` (count) | A member expanded a connector prompt into their composer with a slash command (KOBE-988); never the argument values or the prompt text |
| `mcp.connector.prompts_drift` | site | `connectorId`, `name`, `changed`, `added`, `removed` (prompt names) | The refresh found a connector's prompts changed (KOBE-988): changed approved prompts are offered nowhere until a Site admin approves them again, new ones wait for review, removed ones are gone. System actor |
| `mcp.connector.prompts_pinned` | site | `connectorId`, `name`, `listed`, `invalid` (counts), `truncated` | The refresh stored a connector's first prompt listing (KOBE-988); every prompt waits for a Site admin's review. Counts only. System actor |
| `mcp.connector.prompts_skipped` | site | `connectorId`, `name`, `reason` | The refresh began not listing a connector's prompts while its tools were checked (KOBE-988): an auth wall, an RPC error, an outdated proxy, a failed write; the stored prompts stay as they were. System actor |
| `mcp.connector.prompts_team_changed` | team | `connectorId`, `name`, `commands` (names of the prompts now enabled) | A Workspace admin changed which Site-approved prompts of a connector its members may use as slash commands (KOBE-988) |
| `mcp.connector.protocol_changed` | site | `connectorId`, `name`, `era`, `version`, `previousEra`, `previousVersion` (era modern or legacy; version a date), `toolsChanged` | A probe found a connector's server speaking another MCP protocol era or version than recorded (KOBE-1012): recorded only, no re-approval; tool changes found by the same probe follow the drift rules. System actor |
| `mcp.connector.reapproved` | site | `connectorId`, `name`, `tools`, `templates` (URI and SHA-256, KOBE-434) | A site admin re-approved drifted tools (KOBE-102) |
| `mcp.connector.refresh_skipped` | site | `connectorId`, `name`, `reason` (auth_required) | The periodic refresh began skipping a connector that asks for credentials with no usable site key or admin key (KOBE-431); site admins are emailed and see it on the connector page. System actor |
| `mcp.connector.refreshed` | site | `connectorId`, `name`, `outcome` (unchanged, drifted, pinned, failed), `reason?` (failure code), `changed`, `added`, `removed` (counts), `credential?` (site_key, admin_key, admin_oauth, none), `adminId?` | A site admin re-probed a connector now with the Re-probe button (KOBE-430): the periodic refresh's probe and drift for one connector, or the pin path when it had no pins. Counts only; never tool names, the URL or a key |
| `mcp.connector.registered` | site | `connectorId`, `name`, `authKind` | A site admin registered an MCP server (KOBE-100); the URL is not recorded |
| `mcp.connector.removed` | site | `connectorId`, `name`, `soft`, `teams`, `siteKeyDropped`, `grants`, `skillsArchived?` | A connector was removed; `soft` when teams still used it so it stays disabled (KOBE-100); its site key and member grants are destroyed with it (KOBE-454); its Catalog skills are archived and leave every Workspace (KOBE-1019) |
| `mcp.connector.resource_template_reviewed` | site | `connectorId`, `name`, `templateId`, `decision` (approved, disabled), `hash` (SHA-256 of the definition) | A Site admin approved or disabled one connector resource template definition (KOBE-1119, CR-2); only approved templates are offered to agents |
| `mcp.connector.resource_templates_drift` | site | `connectorId`, `name`, `changed`, `added`, `removed` (counts) | The refresh found a connector's resource templates changed (KOBE-1119): changed approved templates are disabled until a Site admin approves them again, new ones wait for review, removed ones are gone. System actor |
| `mcp.connector.resource_templates_pinned` | site | `connectorId`, `name`, `listed`, `invalid` (counts), `truncated` | The refresh stored a connector's first resource template listing (KOBE-1119); every template waits for a Site admin's review. Counts only. System actor |
| `mcp.connector.resource_templates_skipped` | site | `connectorId`, `name`, `reason` | The refresh began not listing a connector's resource templates (KOBE-1119): an auth wall, an RPC error, an outdated proxy, a failed write; the stored templates stay as they were. System actor |
| `mcp.connector.resources_set` | site | `connectorId`, `name`, `enabled` | A Site admin turned a connector's "Let agents read this connector's resources" switch on or off (KOBE-1119, CR-1; off by default); recorded only on a change |
| `mcp.connector.resources_team_changed` | team | `connectorId`, `name`, `enabled` | A Workspace admin turned a connector's resources off, or on again, for the Workspace (KOBE-1119, CR-3; on by default); recorded only on a change |
| `mcp.connector.site_key_removed` | site | `connectorId`, `name`, `reason` (removed, url_changed, mode_changed, connector_removed) | A connector's site-wide API key was removed by an admin, or dropped because its URL or credential mode changed (KOBE-303) or the connector was removed (KOBE-454) |
| `mcp.connector.site_key_set` | site | `connectorId`, `name`, `replaced` | A site admin set or replaced a connector's site-wide API key (KOBE-303); never the key or its hint |
| `mcp.connector.skill_approved` | site | `connectorId`, `name`, `skillUri`, `skillName`, `manifestHash`, `skillId`, `registryVersionId`, `kaijuName`, `semver`, `verdict`, `scanOverride?`, `acknowledgedFindings`, `first` | A Site admin approved a connector skill's manifest in the connector's review (KOBE-1018, Skills over MCP): it became a Catalog version (`first`: the Catalog skill was made now) with publisher `connector` |
| `mcp.connector.skill_declined` | site | `connectorId`, `name`, `skillUri`, `skillName?`, `reason` (invalid, name_mismatch, frontmatter_too_large, dynamic, too_many_files, too_large, skill_md_too_large) | Kaiju declined a skill a connector lists before fetching anything (KOBE-1017, MS-7): generated content, over the extension's limits, or malformed. System actor |
| `mcp.connector.skill_fetched` | site | `connectorId`, `name`, `skillUri`, `skillName`, `manifestHash`, `files`, `bytes`, `verdict` (pass, caution, block, unscanned) | A Site admin opened a connector skill's review: Kaiju fetched and verified its files once through mcp-proxy with the connector's admin credential and scanned them (KOBE-1018, MS-4). Never the content |
| `mcp.connector.skill_rejected` | site | `connectorId`, `name`, `skillUri`, `skillName`, `manifestHash`, `approvedKept` | A Site admin rejected a connector skill's manifest (KOBE-1018): the same manifest is not offered again, a later change is; an approved skill keeps serving its approved version |
| `mcp.connector.skills_pinned` | site | `connectorId`, `name`, `skills`, `declined` (counts), `truncated` | The refresh stored a connector's first skill listing (KOBE-1017, Skills over MCP); the skills wait for a Site admin's review. Counts only. System actor |
| `mcp.connector.skills_skipped` | site | `connectorId`, `name`, `reason` | The refresh began not listing a connector's skills while its tools were checked (KOBE-1017): an auth wall, an RPC error, an outdated proxy, a failed write; the stored skills stay as they were. System actor |
| `mcp.connector.skills_sync_failed` | site | `connectorId`, `reason`, `attempts`, `error` (code) | A connector sync job failed on every retry and was parked as failed; the queue moved on (KOBE-1019). System actor |
| `mcp.connector.skills_synced` | site | `connectorId`, `reason` (approved, refreshed, connector_removed, connector_changed), `teams`, `masked`, `added?`, `removed?`, `optedOut?`, `nameConflicts?` | A connector sync job finished across every Workspace: installs of the connector's skills follow the connector (KOBE-1019, Skills over MCP). System actor; counts left out when one is 1 or 2 (SK26) |
| `mcp.connector.team_changed` | team | `connectorId`, `name`, `change` (enabled, exposure_changed, disabled, member_site_credentials), `exposure?` (read_only, all, custom), `tools?` (the custom tick list, Pi tool names), `memberSiteCredentials?` | A team admin enabled a connector for the team, changed its exposure or tick list, disabled it (KOBE-104), or turned "Members may use their Site credential" on or off (KOBE-934, `memberSiteCredentials`); no event when nothing changed; never URLs or credentials |
| `mcp.connector.template_placement_set` | site | `connectorId`, `name`, `uri`, `previous`, `placement` | A site admin set where a pinned MCP Apps template opens (`chat`, `artifacts` or `rail`, KOBE-531); recorded only on a change |
| `mcp.connector.templates_skipped` | site | `connectorId`, `name`, `reason` | The refresh began not checking a connector's MCP Apps templates while its tools were checked (KOBE-433): resources/list failed, an outdated proxy, a failed write. Site admins are emailed and see it on the connector page. System actor |
| `mcp.connector.tool_exposure_set` | site | `connectorId`, `name`, `previous`, `toolExposure` (auto, direct, deferred) | A site admin set how a connector's tools reach the model (KOBE-1067): Automatic (deferred above 15 tools), Direct or Deferred (found through `tool_search`); recorded only on a change |
| `mcp.connector.updated` | site | `connectorId`, `name`, `changed` (name, url, iconUrl, authKind, status, credentialSource), `previousName?` | A connector was edited; `changed` lists field names only (KOBE-100). The upgrade to Kaiju's built-in connector names renamed a registered `kaiju` or `kaiju-git` to `<name>-registered` with the system as actor and the old name in `previousName` (KOBE-826) |
| `mcp.context_starters_sample` | team | `connectorId`, `userId`, `tool`, `call` (describe, sample), `objectKind` (table, view, item), `decision` (allowed, denied), `reason`, `credential?` (none, member, member_site, site; allowed calls) | The server called a connector's read-only describe or sample tool for an object a member attached to a new conversation, to write suggestions for it (KOBE-1001); checked like an MCP App's own call. Never arguments, names, rows or credentials |
| `mcp.elicitation.answered` | team | `elicitationId`, `connectorId`, `userId`, `runId`, `threadId`, `tool`, `mode` (form, confirm, url), `action` (accept, decline, cancel), `answeredBy` (member, timeout, run_ended, kaiju, rule), `reason?` (secret_fields, url_not_allowed, unsupported_request, unattended, remembered_approval, allow_rule, not_shown), `decidedBy?` | A connector's request for the member's input during a tool call was answered (KOBE-986): by the member, when it timed out, when the run ended, by Kaiju (a request it refuses, or an unattended run) or by a rule. Never the request's text or the answer |
| `mcp.grant.added` | team | `connectorId`, `name` | A user added their own API key for a connector their team enabled (KOBE-108). The key and its hint are never recorded |
| `mcp.grant.refresh_failed` | team | `connectorId`, `name`, `reason` (`rejected`, `no_refresh_token`, `issuer_changed`) | An OAuth token refresh failed for good; the grant was dropped and the user must reconnect (KOBE-110). `issuer_changed`: the connector's server now names another authorization server, so the refresh token was not sent (KOBE-1014). Never records a token |
| `mcp.grant.refused` | team | `connectorId`, `name`, `reason` | A stored OAuth token was not served because it was issued for a different server than the connector's current URL (KOBE-109), or the user is deactivated or no longer a member (`user_inactive`, KOBE-110). Never records the token |
| `mcp.grant.removed` | team | `connectorId`, `name`, `userId`?, `reason`? (member_removed, deactivated, deprovisioned, reactivated, moved_to_site) | A user's grant for a connector was removed: by the user (KOBE-108), or dropped by a URL/mode change or the connector's removal (KOBE-454), or because the member left (KOBE-696: removed from the team, deactivated, or deprovisioned by the identity provider; also the offboarding sweep's cleanup, actor system; `reactivated`: keys a failed deactivation step left, deleted on reactivation; `moved_to_site`: an OAuth sign-in the member moved to their Site credential with Use this for all Workspaces, KOBE-934) |
| `mcp.grant.replaced` | team | `connectorId`, `name` | A user replaced their API key for a connector (KOBE-108) |
| `mcp.kobe.team_level_changed` | team | `from`, `to` (docs, read, read_write) | A team admin changed the team's level of the built-in Kaiju connector in Team console › Connectors (KOBE-623); no event when nothing changed |
| `mcp.list_refused` | team | `sandboxId`, `userId`, `connectorId`, `reason` | The MCP proxy asked to list the tools of a connector the team has not enabled; nothing is offered (KOBE-106), throttled per sandbox |
| `mcp.resource_list` | team | `sandboxId`, `userId`, `connectorId`, `runId?`, `threadId?`, `kind` (resources, templates), `decision` (allowed, denied), `reason`, `credential?` | The server decided a connector resource or resource template listing for the MCP proxy (KOBE-1119); counts and entries are never recorded here. Denials throttled per sandbox |
| `mcp.resource_read` | team | `sandboxId`, `userId`, `connectorId`, `runId?`, `threadId?`, `toolCallId?`, `uriSha256`, `scheme`, `decision` (allowed, denied), `reason`, `approvalId?`, `approvalFailure?`, `maxBytes?`, `credential?` | The server decided an agent's read of a connector resource for the MCP proxy (KOBE-1119, CR-9): the URI's SHA-256 and scheme only, never the URI or the content; every allowed read before it is forwarded, denials throttled per sandbox |
| `mcp.site_credential.added` | site | `connectorId`, `name`, `kind` (api_key, oauth), `reason`? (promoted) | A member set their own Site credential for a connector, used in every Workspace that enables it (KOBE-934, My connectors); `promoted`: copied from their credential in a Workspace. Site log; never the key, token or hint |
| `mcp.site_credential.removed` | site | `connectorId`, `name`, `userId`?, `reason`? (deactivated, deprovisioned, reactivated, connector_changed, refresh_rejected, no_refresh_token, issuer_changed) | A member's Site credential was deleted (KOBE-934): by the member (no reason), or by the system when the account was deactivated or deprovisioned (or reactivated after a failed step), the connector's URL, auth kind or mode changed or it was removed, the OAuth server refused a refresh for good, or the connector's server now names another authorization server (`issuer_changed`, KOBE-1014) |
| `mcp.site_credential.replaced` | site | `connectorId`, `name`, `kind` (api_key, oauth) | A member replaced their Site credential for a connector: a new key, or signed in again (KOBE-934) |
| `mcp.task.cancelled` | team | `taskRef`, `connectorId`, `userId`, `tool`, `threadId?`, `cause` (stopped, member, thread_deleted) | Kaiju sent `tasks/cancel` for a parked connector task (KOBE-987): the run was stopped, the member stopped the task on its card, or the conversation was deleted |
| `mcp.task.completed` | team | `taskRef`, `connectorId`, `userId`, `tool`, `threadId`, `resumedRunId` | A parked connector task completed and its result was posted into the conversation as a new run (KOBE-987). Never the result. System actor |
| `mcp.task.created` | team | `taskRef`, `connectorId`, `userId`, `tool`, `threadId`, `runId` | A connector answered an allowed tool call with a long-running task (MCP Tasks extension), which Kaiju parked and polls in the background (KOBE-987). `taskRef` is Kaiju's id, never the connector's task id; never the input or result |
| `mcp.task.failed` | team | `taskRef`, `connectorId`, `userId`, `tool`, `threadId?`, `failure` (task_failed, expired, upstream_failed, resume_failed, not_connected) | A parked connector task ended without a result in the conversation (KOBE-987): the connector said it failed, it expired, polling it kept failing, the member's connection was gone, or the conversation could not continue. System actor |
| `mcp.tool_call` | team | `sandboxId`, `userId`, `connectorId`, `tool`, `runId?`, `threadId?`, `toolCallId?`, `decision` (allowed, denied), `reason`, `risk?`, `approvalId?`, `approvalFailure?`, `ruleId?`, `credential?` (none, member, member_site, site; allowed calls) | The server decided an MCP `tools/call` for the MCP proxy (actor: the sandbox's user); every allowed call before it is forwarded, denials throttled per sandbox |
| `mcp.web_search.configured` | site | `provider`, `enabled`, `keyChanged` | A site admin set the web search provider, its switch, or replaced its key (KOBE-113). The key and its hint are never recorded. Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay |
| `mcp.web_search.removed` | site | `provider` | A site admin removed the web search provider and key (KOBE-113). Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay |
| `mcp.web_search.team_changed` | team | `enabled` | A team admin turned web search on or off for the team (KOBE-113). Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay |
| `memory.candidate.accepted` | team | `candidateId`, `passId`, `threadId`, `scope`, `itemId`, `version`, `edited`, `batch` | The thread's author saved a learning candidate from To review (KOBE-396); `edited`: statement, kind or scope changed first; `batch`: part of Save all mine |
| `memory.candidate.added_to_project` | team | `candidateId`, `passId`, `threadId`, `projectId`, `memoryDocId`, `version`, `edited` | The thread's author added a learning candidate under `## Learned` in the project's `MEMORY.md` from To review after approving the signed change (KOBE-398); `edited`: the statement changed first. A `memory.written` (scope `project`, `actorKind: "user"`) records the Notes version |
| `memory.candidate.dismissed` | team | `candidateId`, `passId`, `threadId` | The thread's author dismissed a learning candidate (KOBE-396); later passes over the thread don't offer it again |
| `memory.deleted` | team | `scope`, `memoryDocId`, `version` | A memory file was soft-deleted; versions stay (KOBE-155) |
| `memory.item.archived` | any | `scope`, `itemId`, `version` | A semantic memory item was archived; never deleted, versions stay (KOBE-377) |
| `memory.item.changed_under_hold` | site | `itemId`, `version`, `before` and `after` (`kind`, `tagCount`, `tagsHmac` (HMAC-SHA-256 under a key derived from the server's auth secret, of the sorted, lowercased tag list as JSON), `policy`, `asOf`) | A Site item's kind, tags, Policy flag or as-of date changed while a Site-wide legal hold is in force (KOBE-647): the item row keeps no history, so this row keeps the earlier kind, Policy flag and as-of date; tags only as a count and a keyed fingerprint, never the values |
| `memory.item.created` | any | `scope` (user, portable, team, site), `itemId`, `kind`, `version`, `actorKind` (user, import, pass, proposal), `pinned`, `policy` | A semantic memory item was saved, pinned or as Policy included; never the statement or tags (KOBE-377). Workspace items are team events; portable and Site items are site events, so for a person's portable preferences Site admins see the item id, kind and action only, never the statement (all `memory.item.*` events) |
| `memory.item.pinned` | any | `scope`, `itemId` | A semantic memory item was pinned (KOBE-377) |
| `memory.item.restored` | any | `scope`, `itemId`, `version` | An archived semantic memory item was restored (KOBE-377) |
| `memory.item.reverted` | any | `scope`, `itemId`, `fromVersion`, `version` | Undo: a new version copying an earlier one (KOBE-377) |
| `memory.item.superseded` | any | `scope`, `itemId`, `supersededBy` | A new item replaced this one in the same scope (KOBE-377) |
| `memory.item.unpinned` | any | `scope`, `itemId` | A semantic memory item was unpinned (KOBE-377) |
| `memory.item.updated` | any | `scope`, `itemId`, `version`, `previousVersion`, `changed` (statement, kind, tags, as_of) | A semantic memory item was edited (KOBE-377) |
| `memory.items.exported` | any | `scope`, `format` (json, csv), `count`, `includeInactive` | A semantic memory scope was exported; counts only (KOBE-377) |
| `memory.items.imported` | any | `scope`, `format` (json, csv), `created`, `skipped` | A semantic memory import was committed; counts only (KOBE-377) |
| `memory.lint.override` | any | `scope`, `itemId`, `version`, `warnings` (codes) | An item was saved over lint warnings (KOBE-377, SM18) |
| `memory.pass.completed` | team | `passId`, `threadId`, `replied`, `stored`, `dropped`, `skillHints`, `attempts` | A learning pass completed: candidate counts only (KOBE-393); tokens and cost are on the run's usage |
| `memory.pass.failed` | team | `passId`, `threadId`, `reason` (budget_exhausted, learning_model_unavailable, memory_disabled, schema_rejected, timeout, model_error, cancelled, thread_busy, interrupted), `attempts` | A learning pass failed (KOBE-393); `interrupted`: a stopped server's pass, failed by the system |
| `memory.pass.started` | team | `passId`, `threadId`, `modelAlias`, `extractorVersion`, `entries`, `partial`, `truncated`, `summarised` | A person started a learning pass on their thread (KOBE-393); never statements, quotes or message text |
| `memory.policy.override` | any | `scope`, `itemId`, `version`, `conflicts` | An item was saved despite contradicting Policy (KOBE-377, SM23); `conflicts` lists each Policy item (`id`, `version`; KOBE-379) |
| `memory.policy.set` | site | `itemId`, `version`, `policy` | A Site item was made Policy, or no longer Policy (KOBE-377, SM23) |
| `memory.proposal.accepted` | team | `proposalId`, `proposerId`, `itemId`, `version`, `edited` | A curator approved a Workspace proposal as a Workspace memory (KOBE-397); `edited`: Edit and approve. Never the proposer (self-approval is refused) |
| `memory.proposal.created` | team | `proposalId`, `candidateId` (null once its conversation is gone), `edited`, `repropose`, `previousId` | A member proposed a learning candidate to the Workspace's curators (KOBE-397); `edited`: statement or kind changed first; `repropose`: an expired proposal sent again, or one sent back for changes proposed again (`previousId`) |
| `memory.proposal.dismissed` | team | `proposalId`, `proposerId`, `outcome` (dismissed, changes_requested) | A curator turned a Workspace proposal down with a reason (KOBE-397): dismissed, or sent back to the proposer's To review for changes |
| `memory.restored` | team | `scope`, `memoryDocId`, `fromVersion`, `version` | Undo or restore: a new version copying an earlier one (KOBE-155) |
| `memory.settings_changed` | team | `memoryEnabled`, `projectMemoryEnabled` | A team admin changed the team's memory switches (KOBE-155) |
| `memory.site_proposal.accepted` | site | `proposalId`, `fromTeamId`, `proposerId`, `outcome` (approved, merged), `itemId`, `version`, `edited` | A Site admin or Site memory steward approved a Site proposal as a Site memory, or merged it into one as its next version (step 2); never the proposer |
| `memory.site_proposal.confirmed` | team | `proposalId`, `proposerId`, `edited`, `round` | A Team admin confirmed a Site proposal for the Site (step 1); `edited`: Edit and confirm; `round`: changes rounds so far |
| `memory.site_proposal.created` | team | `proposalId`, `source` (candidate, item), `candidateId`, `itemId`, `confirmed`, `edited` | A Workspace member proposed a statement to the Site (KOBE-403) from their To review candidate, or a curator from a Workspace memory; `confirmed`: a Team admin proposed it (step 1 skipped); never the statement or justification |
| `memory.site_proposal.decided` | team | `proposalId`, `proposerId`, `outcome` (approved, merged, rejected, changes_requested, expired), `round`, `itemId`, `version` | The proposing Workspace's record of a Site decision on its proposal (KOBE-403): the Site memory it became (approved, merged), or rejected, or sent back for changes, or `expired` after 30 days undecided (KOBE-653); recorded with the system as actor, the deciding Site curator is the actor of the paired site event; never the reason or note |
| `memory.site_proposal.dismissed` | site | `proposalId`, `fromTeamId`, `proposerId`, `outcome` (rejected, changes_requested), `round` | A Site curator rejected a Site proposal with a reason, or sent it back to the Workspace for changes (at most 3 rounds); never the reason or note |
| `memory.site_proposal.endorsed` | team | `proposalId`, `proposerId` | A Workspace curator (memory steward or Team admin) endorsed a Site proposal |
| `memory.site_proposal.withdrawn` | team | `proposalId`, `proposerId`, `by` (proposer, team_admin, workspace_deletion), `fromState` (awaiting_team, awaiting_site, changes_requested) | A Site proposal was withdrawn before the Site decided; `workspace_deletion` (system): its Workspace was deleted (KOBE-796) |
| `memory.site_settings_changed` | site | `memoryEnabled`, `projectMemoryEnabled` | A site admin changed the site-wide memory switches (KOBE-155) |
| `memory.steward.granted` | team | `userId` | A Team admin made a member a Workspace memory steward (KOBE-380) |
| `memory.steward.revoked` | team | `userId` | A Team admin took a member's Workspace memory steward grant (KOBE-380) |
| `memory.suggestion.accepted` | team | `suggestionId`, `threadId`, `projectId`, `memoryDocId`, `version`, `edited` | A project editor, owner or Team admin approved a reader's suggestion: it went under `## Learned` in the project's `MEMORY.md` through the signed change (KOBE-652). A `memory.written` (scope `project`, `actorKind: "user"`) records the Notes version |
| `memory.suggestion.created` | team | `suggestionId`, `candidateId`, `passId`, `threadId`, `projectId`, `edited` | A project reader suggested a learning candidate for the project's notes from To review (KOBE-652); `edited`: the statement or kind changed first. Never the statement or evidence |
| `memory.suggestion.dismissed` | team | `suggestionId`, `threadId`, `projectId`, `reasonGiven` | A project editor, owner or Team admin dismissed a reader's suggestion (KOBE-652); `reasonGiven`: they wrote a reason (never logged; the suggester sees it) |
| `memory.written` | team | `scope`, `memoryDocId`, `version`, `previousVersion?`, `actorKind`, `sizeBytes` | A memory file got a new version; never the path or content (KOBE-155) |
| `models.budget.changed` | any | `scope` (install, team, user), `userId?`, `monthlyUsd`, `dailyUsd`, `monthlyVolume?`, `dailyVolume?` (token budgets), `memberDefault?`, `requestsPerMinute?`, `removed?` | A dollar or token budget, or the per-user request rate, was set, changed or removed (KOBE-42): site admins for the install, team admins for the team or a member |
| `models.budget.reached` | any | `scope`, `userId?`, `period` (month, day), `periodStart`, `unit` (usd, tokens), `limit`, `spent` | A budget was used up (actor: system; once per budget and period): new model calls and runs are refused at its level and active runs end after their current step (D30) |
| `models.catalog.changed` | site | `alias`, `change` (added, updated, removed), `providerId?`, `model?`, `pricesChanged?` (KOBE-43), `priceId?` (the price-history row the change started, KOBE-977; the amounts are there, not in the event) | A catalog alias was added, re-pointed, re-priced or removed (removal also disables it for every team); a price change starts a new row of the price history, so past spend keeps its price; once per site the system ticks image input (`imageSupportChanged`) for models Bifrost reports as image-capable (KOBE-1144) |
| `models.followups.changed` | team | `enabled` | A team admin turned post-run follow-up suggestions on or off for the team (KOBE-222, CE21) |
| `models.logo.changed` | site | `target` (provider, model), `providerId?`, `alias?`, `change` (bundled, uploaded, reset), `icon?` (the bundled icon's id), `sha256?` (the uploaded file's; never the bytes) | A site admin chose another bundled logo, uploaded a logo, or went back to the automatic logo for a provider or a catalog model (KOBE-892) |
| `models.prices.refreshed` | site | `outcome` (ok, failed, not_allowed), `providers`, `models` (counts) | A Site admin refreshed the models.dev price list through the egress proxy (KOBE-977); `not_allowed` when the site egress ceiling does not allow its host |
| `models.provider.added` | site | `providerId`, `kind`, `keySet`, `privateNetwork`, `cacheMarks?` (gateway prompt caching), `endpointHost` | A site admin added a model provider (KOBE-40); never the API key |
| `models.provider.changed` | site | `providerId`, `kind`, `keyChanged`, `baseUrlChanged`, `privateNetwork`, `cacheMarks?` (gateway prompt caching), `endpointHost` (where the key is sent) | A provider's name, endpoint, private-network flag, prompt caching or API key changed (the key itself is never recorded) |
| `models.provider.models_refreshed` | site | `providerId`, `kind`, `outcome` (ok, failed, unavailable), `models` (count) | A site admin asked the gateway to list a provider's models with its stored key (KOBE-44 model picker); never the provider's answer or the key |
| `models.provider.removed` | site | `providerId`, `kind` | A provider without catalog models was removed |
| `models.team.changed` | team | `alias`, `enabled`, `isDefault` | A team admin enabled or disabled a catalog model for the team, or changed its default; also Kaiju enabling the Site judge and the default model in the Registry team when it is created or the Site judge changes (KOBE-995) |
| `platform.isolation.changed` | site | `from`, `to`, `runtimeClass?`, `handler?`, `replica` | A server replica lost or regained isolation, or started without it (system) |
| `platform.restore.completed` | site | `backupCreatedAt`, `tables`, `rows`, `operator`, `auditHeadSeq?`, `auditHeadHash?`, `replacedAuditHeadSeq?`, `replacedAuditHeadHash?`, `replacedAuditRows?` | `kaiju restore` loaded and verified a backup (system, same transaction) |
| `policy.agent_variable_values.updated` | any | `scope` (site, team), `enabled` (null: the team follows the Site default) | The Site default or a team's choice of whether the agent's `editor_read` shows string, bytes and container values was saved (KOBE-848) |
| `policy.dangerous_mode.applied` | team | `runId`, `toolCallId`, `tool`, `agentId?`, `agentVersion?`, `enforcementPoint` (sandbox, mcp_proxy) | An admin's Dangerous agent let a call run without asking (AC1, KOBE-476), one row per call and enforcement point |
| `policy.remember_limits.updated` | any | `scope` (site, team), `scopes`, `maxDurationSeconds`, `mcpTools`, `exactOnly`, `approveAll` | The site floor's or a team's limits on remembered approvals were saved (KOBE-289) |
| `policy.rule.applied` | team | `ruleId`, `runId`, `toolCallId`, `tool`, `rememberScope`, `enforcementPoint` (sandbox, mcp_proxy) | A member's remembered approval let a call run without asking (KOBE-289), one row per call |
| `policy.rule.created` | any | `ruleId`, `scope` (install, team, user), `effect`, `toolGlob`, `argPatternEntries`, `expiresAt`, `rememberScope?`, `threadId?`, `runId?` | Tool rule created (site floor: install; team and user rules: team) |
| `policy.rule.deleted` | any | as `policy.rule.created` | Tool rule deleted, including a member revoking their own remember-rule |
| `policy.rule.updated` | any | as `policy.rule.created` | Tool rule replaced |
| `policy.settings.updated` | site | `setting` (prompt_sandbox_writes), `value` | Site policy switch changed |
| `project.attach_to_new_changed` | team | `projectId`, `attachToNew`, `reason?` (unmarked, archived, replaced) | A shared folder was marked Attach to new conversations by an owner or team admin, or lost the mark: taken off, the folder was archived, or another folder took its place (KOBE-1208) |
| `project.checked_out` | team | `projectId`, `baseSeq` (null for a project with no commit) | A member checked a project out to edit it (CM2) |
| `project.checkout_discarded` | team | `projectId`, `userId`, `reason` (discarded, member_removed, access_lost, project_deleted, saves_directly) | A working copy ended without a commit (CM5 Discard, or the member left the workspace or was deactivated, PJ3/MT4; deactivation is recorded with the system actor, KOBE-578; or a role change took away edit, `access_lost`, KOBE-579); or the project was deleted, `project_deleted`, KOBE-780; or it was switched to saving directly, `saves_directly`, by the actor, KOBE-1201 |
| `project.commit_reverted` | team | `projectId`, `commitId`, `seq`, `revertedSeq` | A revert wrote a new commit equal to the tree at `revertedSeq` (CM7) |
| `project.committed` | team | `projectId`, `commitId`, `seq`, `authorKind` (user, agent), `threadId?`, `runId?`, `source?` (proposal; my_files: added from the member's My files, KOBE-1206), `proposalId?`, `approvalId?`, `ruleId?`, `ruleScope?` (user, team: what allowed an agent to save shared files, KOBE-1212), `added`, `modified`, `deleted`, `fileCount`, `bytes` | A commit became the project head (CM5, CM6; an accepted agent proposal, KOBE-591); never paths, names, messages or content |
| `project.created` | team | `projectId`; a shared folder's row also `kind` (folder) and `editAccess` (contributors, chosen) (KOBE-1201), and `from` (my_files: shared from the member's My files, project: copied from `sourceProjectId`) when it was not made empty (KOBE-1205); rows before KOBE-587 also carry `visibility` (workspace, restricted), rows before KOBE-577 `membersMode` | Project or shared folder created (D23, KOBE-161); never its name or instructions |
| `project.deleted` | team | `projectId`, `workingCopies`, `uncommittedWorkingCopies` (KOBE-780; absent on older rows); a shared folder's row also `kind` (folder) and `attachedProjects` (KOBE-1210) | Project or shared folder deleted (refused while threads, memory or files remain) |
| `project.edit_access_changed` | team | `projectId`, `from`, `to` (contributors, chosen) | An owner or team admin changed who may edit a shared folder: every contributor, or only the people chosen (KOBE-1201) |
| `project.file_added` | team | `projectId`, `fileId`, `source` (upload; proposal on rows from before WS-7, the agent no longer proposes files), `sizeBytes`; `importedFrom` for Add to project (`{kind: artifact, artifactId, version}` or `{kind: workspace_file}`, no path or hash, KOBE-585) | A file joined a project (KOBE-162); an agent proposal only after its signed approval (before WS-7); never names or content; Add to project (KOBE-585) copies an artifact version or the caller's own workspace file |
| `project.file_removed` | team | `projectId`, `fileId` | A file left a project (KOBE-162) |
| `project.file_restored` | team | `projectId`, `commitId`, `seq`, `restoredSeq` | One file was put back to its version at `restoredSeq` as a new commit (KOBE-1201); never its name |
| `project.folder_attached` | team | `projectId`, `folderId` | A project editor attached a shared folder to the project: its conversations read it (KOBE-1208) |
| `project.folder_detached` | team | `projectId`, `folderId` | A project editor detached a shared folder from the project (KOBE-1208) |
| `project.history_pruned` | team | `projectId`, `commits`, `treeEntries`, `blobsQueued`, `rule` (commits, days, hard_cap, or time: the 30 days and daily versions of a shared folder or a project that saves directly) | A retention sweep removed project history (GV3); never the head, a checkout base or held history; `treeEntries` counts the stored file versions that went with it |
| `project.member_added` | team | `projectId`, `userId`, `role` | Member added to a project |
| `project.member_removed` | team | `projectId`, `userId` | Member removed from a project |
| `project.member_role_changed` | team | `projectId`, `userId`, `from`, `to` (owner, editor; reader on rows before KOBE-587), `roles` (`{owner, editor}` counts after the change, plus `reader` on rows before KOBE-587; rows before KOBE-577 say `member` and have no `roles`) | Project role changed (GV4) |
| `project.owner_transferred` | team | `projectId`, `toUserId`, `fromUserId` (the handing owner; null when a team admin assigned) | Ownership handed to another member by an owner (who becomes editor; `fromUserId` = the owner) or assigned by a team admin (`fromUserId` null, nobody demoted) (PR5, KOBE-578) |
| `project.save_mode_changed` | team | `projectId`, `from`, `to` (direct, review) | An owner or team admin switched how a project saves changes, or its conversion to a Repo set review (system actor) (KOBE-1201) |
| `project.storage_settings_changed` | team | `historyKeep` (mode all, or commits or days with n), `maxMountedPerMember`, `maxObjects` (null = site default) | A team admin changed the workspace storage settings (GV2, GV3, MT3; KOBE-579): the values in force afterwards |
| `project.updated` | team | `projectId`, `fields` (names of the changed settings), `archived?` (when it was archived: true, or came back: false; KOBE-1210) | Project settings changed; values (instructions, description) are not audited |
| `project.visibility_changed` | team | `projectId`, `from`, `to` (workspace, restricted) | **Retired** (KOBE-587): no longer written, since every workspace member reads every project; rows written before stay. Project visibility changed (Workspaces PR2, KOBE-577) |
| `quick_setup.change` | any | `op` (installed, copied, published, uninstalled, archived, deprecated), `from` and `to` (catalog, team, mine), `move`, `name`, `skillId`, `targetSkillId?`, `semver`, `access?`, `verdict`, `findingsSha256?` (Caution acknowledged), `manifestGenerated?` | A Site admin's Skills QuickSetup Save applied one change; in the Workspace it touched (KOBE-993) |
| `quick_setup.mode_changed` | site | `on`, `until` (when it ends; null when off), `expired?` (ran out; system actor) | A Site admin turned Setup mode on or off in Site settings, or it ran out after 7 days (KOBE-993) |
| `registry.approved` | site | `registryVersionId`, `skillId`, `name`, `semver`, `selfApproved`, `verdict`, `scanOverride?`, `acknowledgedFindings?`, `confirmerApproved?` | A reviewer approved a version into the Catalog; `verdict` block is a Site admin's override; the flags mark a single-admin Site's own approval (KOBE-334, SK22) |
| `registry.authoritative_scorecard` | site | `registryVersionId`, `evalRunId` | A re-run completed; its card (numbers only) is the version's authoritative scorecard (system, KOBE-335) |
| `registry.changes_requested` | site | `registryVersionId` | A reviewer sent the version back to its author's Workbench with comments (KOBE-334) |
| `registry.claimed` | site | `registryVersionId` | A reviewer claimed a submitted version; it is In review (KOBE-334, SK23) |
| `registry.commented` | site | `registryVersionId` | A reviewer commented on a version; the note stays in the Registry (KOBE-334) |
| `registry.deprecated` | site | `registryVersionId`, `skillId`, `name`, `semver`, `from` | A maintainer or Site admin deprecated a published version: new installs need a Team admin's override (KOBE-340, SK31) |
| `registry.evals_rerun` | site | `registryVersionId`, `evalRunId`, `teamId` | A reviewer started the Registry team's re-run of a version's evals (KOBE-335, SK23) |
| `registry.finding_acknowledged` | site | `registryVersionId`, `finding` (`rule@file:line`) | A reviewer acknowledged one Caution finding; Approve needs all of them (KOBE-334, SK32) |
| `registry.mirror.failed` | site | `registryVersionId`, `name`, `semver`, `error` | The git mirror could not push a version; recorded on the first failure of a streak, retries back off silently; the error never holds the token (system; KOBE-343) |
| `registry.mirror.public_confirmed` | site | `url` | A Site admin confirmed that the Catalog's backup may go to a repository anyone can read, before the first push (KOBE-1193) |
| `registry.mirror.pushed` | site | `registryVersionId`, `name`, `semver`, `commit`, `tag`, `existing?` | The git mirror pushed an approved version: its commit and annotated tag are on the remote; `existing` when the remote already had exactly that tag and tree (system; KOBE-343, SK29) |
| `registry.mirror.restored` | site | `draftId`, `teamId` (the Workspace of the draft), `name`, `commit` | A Site admin brought a skill back from the Catalog's backup as a private draft (KOBE-1195) |
| `registry.mirror.retried` | site | `versions` | A Site admin asked the mirror to retry its failed versions now (KOBE-343) |
| `registry.mirror.token_changed` | site | `host`, `signIn` (set or removed) | A Site admin stored or removed the token of the Catalog's backup in the console; never the token (KOBE-1193) |
| `registry.rejected` | site | `registryVersionId`, `blocked` | A reviewer rejected the version; `blocked`: a Site admin also blocklisted its runtime hash (KOBE-334) |
| `registry.rerun_cancelled` | site | `registryVersionId`, `evalRunId` | A reviewer cancelled a re-run; the version's history keeps it (KOBE-335) |
| `registry.retracted` | site | `registryVersionId`, `reason?` (workspace_deletion) | The submitter took back their submission before a decision (KOBE-334); `reason: workspace_deletion` (system): the Workspace that submitted it was deleted (KOBE-796) |
| `registry.revoked` | site | `registryVersionId`, `skillId`, `name`, `semver`, `from`, `blocklisted` | A Site admin revoked a version: its runtime hash is blocklisted, it stops at the next fetch everywhere (KOBE-340, SK31) |
| `registry.submitted` | site | `registryVersionId`, `skillId`, `name`, `semver`, `newSkill` | A version was submitted to the Site Registry for review (KOBE-333) |
| `registry.unclaimed` | site | `registryVersionId` | A reviewer let go of a claim; the version waits in the queue again (KOBE-334) |
| `registry.undeprecated` | site | `registryVersionId`, `skillId`, `name`, `semver`, `to` (approved) | A maintainer or Site admin undid a version's deprecation (KOBE-340) |
| `registry.unrevoked` | site | `registryVersionId`, `skillId`, `name`, `semver`, `to`, `unblocked`, `blockReplaced?` | A Site admin undid a revoke: the version returns to the state it had, the entry its revoke added is lifted (KOBE-340) |
| `registry.version_published` | site | `registryVersionId`, `skillId`, `name`, `semver`, `publisher` (site), `publishedBy`, `verdict`, `runtimeHash`, `previousPublisher` (kaiju, maintainer or site; rows from before the rename say kobe for kaiju), `previousSemver` | A Site admin published a version they made in the Site Console straight into the Catalog: scanned, never reviewed (a Block stops it); the previous version's publisher and semver are recorded (KOBE-495) |
| `registry.withdrawn` | site | `registryVersionId`, `skillId`, `name`, `semver`, `from` | A Site admin withdrew a version: no new installs or pins; tracking installs move within their range (KOBE-340, SK31) |
| `retention.blobs_deleted` | team | `blobs`, `kept` | Object-store keys released by purges deleted (`kept`: still referenced elsewhere or outside the team's keys; system, KOBE-18) |
| `retention.compacted` | team | `runs`, `events` | Live events of runs that ended 7+ days ago folded away; the entries keep the conversation (system, D18, KOBE-18) |
| `retention.context_starters_purged` | team | `cached` | Expired suggestions for attachments (cached context-aware starters older than 24 h) deleted by the retention pass (system, count only, KOBE-1001) |
| `retention.eval_cases_purged` | team | `reason` (retention, hold_released), `rows` | Shared eval cases past the team's retention window, or copies kept for a released hold, purged (system, count only, KOBE-276); a departed member's cases go with offboarding, not audited on their own |
| `retention.feedback_history_purged` | team | `rows` | Answer ratings kept for a legal hold (changed or cleared while held) purged once no hold covers the thread's owner or the rater (system, count only, KOBE-275) |
| `retention.file_versions_purged` | team | `rows` | Workspace file versions deleted by the retention pass: per file, beyond the newest N versions and older than D days (Site settings, default 50 versions or 30 days); held members kept (system, a row per batch, count only, KOBE-876) |
| `retention.maximum.change_cancelled` | site | `maximum` (the cancelled one), `kept` | A site admin cancelled a pending lowering of the maximum (KOBE-18) |
| `retention.maximum.changed` | site | `maximum` (30d, 90d, 1y, forever), `previous`, `effectiveAt?` | A site admin changed the longest period any team may keep threads (D6, KOBE-18); `effectiveAt` when it is lowered (7-day grace) |
| `retention.memory_learning_purged` | team | `reason` (retention, offboarding), counts `candidatesExpired`, `proposalsExpired`, `suggestionsExpired`, `passes`, `candidates`, `dismissals`, `watermarks`, `proposals`, `suggestions`, `userId?` | Learn from this chat records: candidates expired (14 d), proposals and project suggestions expired (30 d), passes purged past the window with the decided proposals and suggestions made from them (`proposals`, `suggestions`; pass-less decided ones by decision date, KOBE-671), or a departed member's records 30 days on (always recorded); counts only, held people skipped (KOBE-651) |
| `retention.memory_purged` | team | `reason` (retention, offboarding), `docs`, `versions`, `blobs`, `userId?` (offboarding) | Memory purged by the retention job (superseded versions and files deleted longer than the window ago) or the offboarding sweep (a departed member's personal memory); system, counts only, held memory never included (KOBE-188, D24) |
| `retention.policy.change_cancelled` | team | `period` (the cancelled one), `kept` | A team admin cancelled the team's pending shortening during its grace period (KOBE-18) |
| `retention.policy.changed` | team | `period` (30d, 90d, 1y, forever), `previous`, `effectiveAt?` | A team admin changed the team's retention period (D18, KOBE-18); `effectiveAt` when it shortens: it applies then, after the 7-day grace period |
| `retention.purged` | team | `reason` (retention, trash, offboarding), `threads`, `entries`, `runs`, `events`, `blobs`, `appResults?`, `userId?` (offboarding) | A batch of threads purged by the retention job (system; counts only; held data is never in a batch, KOBE-18) |
| `retention.semantic_memory_purged` | team | `reason` (retention, offboarding), `items`, `versions`, `scrubbed`, `userId?` (offboarding) | Workspace semantic memories purged: archived/superseded memories and old versions past the window, evidence dropped when its conversation was purged (`scrubbed`), or a departed member's personal memories 30 days after they left (always recorded); system, counts only, held memories never included (KOBE-386) |
| `retention.shortening_notified` | team | `period`, `effectiveAt`, `threads`, `recipients` | The team's admins were emailed about an upcoming shortening (system; how many conversations it would delete, never titles; KOBE-18) |
| `retention.site_memory_purged` | site | `lane` (site, portable), `reason` (retention, offboarding), `items`, `versions`, `kept`, `userId?` (offboarding) | Site or portable memories purged: archived/superseded memories and old versions past the Site window (system), or a deactivated person's portable memories purged by a site admin (a row per batch, also when none). `kept`: used by a run in a held workspace or a supersede cycle; counts only (KOBE-386) |
| `retention.skill_drafts_purged` | team | `reason` (retention, offboarding, hold_released), `rows` | Workbench drafts purged past the window, 30 days after their author left, or a hold's released copies (system, counts, KOBE-320) |
| `retention.smart_starters_purged` | team | `starters`, `resources` | Smart Starters not refreshed for 30 days deleted by the retention pass: generated starters and popular resource rows (system, count only, KOBE-893) |
| `retention.table_swept` | team | `table` (events, notifications, run_usage, orbit_evals), `rows` | Rows of a table that would otherwise grow for ever deleted past the period set in the chart (`retention.sweeps`): processed events, read notifications, model usage rows, finished agent evals; held members kept (system, a row per batch, count only, KOBE-741) |
| `retention.workspace_hold_history_purged` | team | `rows` | Old paths of moved workspace files kept for a legal hold, purged by the retention pass once no hold covers the member (system; KOBE-304; count only) |
| `run.budget_stopped` | team | `runId`, `threadId`, `scope` (install, team, user) | A run ended after its step because a budget is used up (D30; system) |
| `run.cancelled` | team | `runId`, `threadId`, `wasActive`, `queuePaused?`, `reason?` | The owner stopped a run or deleted a queued message (D17); `queuePaused: true` when the Stop paused the messages queued behind it (KOBE-26); `reason` (owner_deactivated, member_removed; system): a scheduled run cancelled because its owner was deactivated or left the team (KOBE-180); `reason` workspace_deletion (system): any run of a Workspace whose deletion was approved (KOBE-790) |
| `run.editor_read` | team | `userId`, `threadId`, `runId`, `toolCallId`, `what` (output, log, variables), `outcome` (ok, refused, failed) | The agent read the run pane of the `.py` file the user has open in the editor (`editor_read`, KOBE-848); never its content (system) |
| `run.editor_run` | team | `userId`, `threadId`, `runId`, `toolCallId`, `status` (ok, error, interrupted, timeout, restarted, failed, refused) | The agent ran the `.py` file the user has open in the editor (`editor_run`, KOBE-848, after its policy decision); never paths, code or output (system) |
| `run.failed_stalled` | team | `runId`, `threadId`, `idleMinutes` | The run sweep failed a run that recorded nothing for `idleMinutes` (`no_progress`, KOBE-994); Pi is told to abort it (system) |
| `run.interrupted` | team | `runId`, `threadId`, `cause` (sandbox_gone, not_resumed, pi_exited) | The sandbox wire interrupted an active run (D14; system) |
| `run.queue_paused` | team | `threadId`, `queued` | The owner paused the queue; the `queued` messages wait until resumed (a queued Retry still runs first and is not counted; CE10, KOBE-206) |
| `run.queue_reordered` | team | `threadId`, `queued` | The owner reordered the `queued` messages waiting on the thread (CE10, KOBE-206) |
| `run.queue_resumed` | team | `threadId`, `wasInterrupted` | The owner resumed a paused queue, or chose Continue without retry on an interrupted thread (D14, KOBE-26, KOBE-206) |
| `run.retried` | team | `runId` (the new run), `threadId`, `retryOfRunId` | The owner retried an interrupted run (D14) |
| `sandbox.agent_draft_refused` | team | `sandboxId`, `userId`, `reason` (capability_missing, run_not_active, not_own_run, not_interactive, not_allowed, input_mismatch, replayed), `runId?`, `toolCallId?` | The server refused an `agent.draft_tool` call of the agent draft tools at the gate, or for a run that is not the member's own active interactive one (scheduled, test chat, scenario run or eval) (KOBE-1034); never records names or content (system; at most one per 5 minutes per reason and user) |
| `sandbox.artifact_refused` | team | `sandboxId`, `userId`, `reason` (capability_missing, run_not_active, not_allowed, input_mismatch, artifact_not_found), `tool`, `runId`, `toolCallId` | The server refused an `artifact.put`; never records content (system; at most one per 5 minutes per reason and user) |
| `sandbox.created` | team | `sandboxId`, `userId` | A user's sandbox in a team was claimed (KOBE-22) |
| `sandbox.destroyed` | team | `sandboxId?`, `userId?`, `pod?`, `reason` (isolation_mismatch, isolation_lost) | The server deleted a sandbox or pod not running under the verified isolation runtime (KOBE-22) |
| `sandbox.export_downloaded` | team | `userId`, `files`, `bytes` | A team admin downloaded the zip export of a departed member's workspace (counts only, KOBE-28) |
| `sandbox.file_share_refused` | team | `sandboxId`, `userId`, `reason` (capability_missing, run_not_active, not_allowed, input_mismatch, path_mismatch, not_synced, not_found, too_large, quota_exceeded, scan_rejected), `runId`, `toolCallId` | The server refused a `file.share` (KOBE-150); never records names, paths or content (system; at most one per 5 minutes per reason and user) |
| `sandbox.hibernated` | team | `sandboxId`, `userId`, `idleMinutes`, `trigger` (idle, operator) | A sandbox was hibernated: the D14 idle policy, or forced by an operator tool (system actor) (KOBE-25) |
| `sandbox.lease_violation` | team | `sandboxId`, `userId`, `violation` (unknown_run, unknown_thread, unknown_command), `frameType` | A sandbox named something not leased to it; connection closed (system; at most one per 5 minutes) |
| `sandbox.limit_exceeded` | team | `sandboxId`, `userId`, `limit` (frame_rate, byte_rate, frame_size, run_events, run_bytes, thread_entries, workspace_bytes, workspace_files, workspace_file_size), `runId?` | A sandbox exceeded a wire, storage or workspace-sync limit (KOBE-27: push refused for size, count or quota); connection closed, run failed or push refused (system; throttled) |
| `sandbox.memory_refused` | team | `sandboxId`, `userId`, `op` (put, read), `reason` (capability_missing, run_not_active, not_allowed, input_mismatch, memory_disabled, no_project, not_a_member, approval_denied), `scope?`, `runId?`, `toolCallId?` | The server refused a `memory.put` / `memory.read` (KOBE-156); never records paths or content (system; at most one per 5 minutes per reason and user) |
| `sandbox.offboarded` | team | `userId`, `sandboxId?`, `trigger` (member_removed, deactivated, team_removed, reconciled), `volumeKept`, `retainUntil` | A departed member's sandbox in the team was destroyed at once; the volume is kept 30 days for an admin export (D12, KOBE-28; the admin who acted, else system) |
| `sandbox.project_file_refused` | team | `sandboxId`, `userId`, `reason` (capability_missing, run_not_active, not_allowed, input_mismatch, no_project, not_a_member, path_mismatch, not_synced, not_found, too_large, quota_exceeded, already_exists, approval_denied), `runId?`, `toolCallId?` | The server refused a `project.file_propose` (KOBE-162); never records names, paths or content (system; at most one per 5 minutes per reason and user) |
| `sandbox.restarted` | team | `sandboxId`, `userId`, `cause` (out_of_space, out_of_memory, stopped), `podReason` | A wake found the sandbox pod ended (e.g. evicted: `$HOME` over `sandbox.homeSize`) and deleted it so agent-sandbox starts a new one; claim, Sandbox and `/workspace` volume kept. The kubelet message is in the server log only (KOBE-636) |
| `sandbox.runtime_tampered` | team | `sandboxId`, `userId`, `threadId`, `runId`, `runKind` (message, compaction, branch_summary), `replicaId` (server replica holding the connection) | Pi's private runtime was changed by another process; the agent stopped Pi and the run failed `runtime_tampered` (KOBE-271). Written with the run's failure, once per run; never the agent's reason (system; no IP or user agent) |
| `sandbox.skill_draft_refused` | team | `sandboxId`, `userId`, `reason` (capability_missing, run_not_active, not_allowed, input_mismatch, path_mismatch, not_synced, not_found, invalid_skill, too_large, draft_limit, rate_limited, replayed), `runId?`, `toolCallId?` | The server refused a `skill.draft_save` (KOBE-442), or a `skill.draft_tool` call of the agent's skill draft tools at the gate or for a run that is not the member's own active one (KOBE-962); never records names, paths or content (system; at most one per 5 minutes per reason and user) |
| `sandbox.token_rejected` | team | `sandboxId`, `userId`, `reason` (not_live, not_allowed, sandbox_mismatch) | A validly signed sandbox-wire token was refused (system; throttled) |
| `sandbox.volume_deleted` | team | `userId`, `volumeDeleted`, `files`, `blobs`, `bytes` | The sweep deleted a departed member's volume and workspace copy 30 days after departure; never while a legal hold covers them (system; counts only, KOBE-28) |
| `sandbox.volume_proof` | team | `sandboxId`, `userId`, `accepted`, `reason?` (not_hibernated, refused) | A hibernated sandbox's agent sent its shutdown proof that the workspace copy is complete; accepted, or refused because the hibernation was not committed yet or the sandbox, connection or a pending upload did not match (system, KOBE-733) |
| `sandbox.volume_rebuild_refused` | team | `userId`, `reason` | A confirmed rebuild found at cleanup a claim or volume that is not the one it was confirmed for (`newer_claim`, `newer_volume`: created after the confirm; `replaced`: replaced under the same name while it deleted, a UID precondition failed) and deleted nothing more; the member is told to reload (system, KOBE-739) |
| `sandbox.volume_rebuilt` | team | `sandboxId`?, `userId`, `reason`, `node`?, `firstSeenAt`, `lastSyncedAt`, `legalHold`, `byAdmin` | A member's workspace volume was lost (the claim `Lost`, the PV missing or `Failed`, or its only node missing or not Ready continuously for `sandbox.volumeLoss.graceMinutes` since `firstSeenAt`, the server's first observation) and the member, or a team admin for them (`byAdmin`), confirmed rebuilding it from the last sync (`lastSyncedAt`). Recorded at the confirm, before the old claim and volume are deleted (a failed cleanup is retried); the next wake restores from object storage, where nothing was deleted. Changes after `lastSyncedAt` are lost even if `node` returns. `legalHold`: a hold covered the member; the lost volume could not be kept as evidence (actor: who confirmed, KOBE-739) |
| `sandbox.volume_reclaimed` | team | `sandboxId`, `userId`, `dormantDays` | The dormant-volume reaper deleted a sandbox hibernated for `dormantDays` or more, with its workspace volume, after the agent proved at shutdown that the object-store copy was complete and nothing changed since (no pending or lost uploads, no legal hold); the next wake restores the workspace from that copy (system, KOBE-733; off unless `sandbox.hibernation.reclaim.enabled`) |
| `sandbox.wake_stalled` | site | `teamId`, `sandboxId`, `userId`, `cause`, `detail` | A woken sandbox was not Ready (definite stall signal or the wake budget); the run failed `workspace_unavailable` (`sandbox_failed` for cause `pod_failed`, KOBE-636; `workspace_quota_exhausted` for cause `volume_quota`, the team's volume quota is full, KOBE-733; `workspace_volume_lost` for cause `volume_lost`, the workspace volume was lost, and `workspace_volume_unreachable` or `workspace_volume_lost` for cause `volume_node_down`, its only node is down, by the grace period, KOBE-739; `sandbox_start_failed` for cause `sandbox_start_failed`, the sandbox agent could not move `/workspace/.kobe` at start, KOBE-827). `detail` is the cluster reason and names nodes/volumes (site admins only) (KOBE-192) |
| `sandbox.web_search_queried` | team | `sandboxId`, `userId`, `runId`, `toolCallId`, `provider` | A `web_search` reached the provider (KOBE-114); counts toward the per-run cap (50); never records the query (system). Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay |
| `sandbox.web_search_refused` | team | `sandboxId`, `userId`, `reason` (capability_missing, run_not_active, not_allowed, input_mismatch, replayed), `runId`, `toolCallId` | The server refused a `web_search.query` (KOBE-114); never records the query (system; at most one per 5 minutes per reason and user). Retired by KOBE-606 (built-in web search removed): no longer written; older rows stay |
| `sandbox.woken` | team | `sandboxId`, `userId` | A hibernated sandbox's resume was committed (isolation gate passed; recorded before its pod verifies) (KOBE-25) |
| `schedule.activated` | team | `scheduleId`, `by` (owner, team_admin, agent_available, workspace_deletion) | Schedule resumed; `agent_available` (system): its lent agent is runnable again (KOBE-567); `workspace_deletion` (system): its Workspace's deletion was cancelled (KOBE-790) |
| `schedule.created` | team | `scheduleId`, `agentId`, `active` | Personal schedule created (KOBE-173) |
| `schedule.deactivated` | team | `scheduleId`, `by` (owner, team_admin, deactivation, member_removed, agent_unavailable, workspace_deletion) | Schedule paused; `deactivation`/`member_removed` (system): the owner was deactivated or left the team (KOBE-180); `agent_unavailable` (system): its lent agent left the roster, was suspended or became unavailable (KOBE-567); `workspace_deletion` (system): its Workspace's deletion was approved (KOBE-790) |
| `schedule.deleted` | team | `scheduleId` | Schedule deleted |
| `schedule.updated` | team | `scheduleId`, `agentId` | Prompt, recurrence, timezone, agent or email setting changed |
| `site.branding.updated` | site | `setting` (app_name, show_name, theme, logo, logo_dark, favicon, logo_theme_color, logo_color_light, logo_color_dark), `value` (the name; `true`/`false`; the logo colour `#rrggbb`, or `default` when cleared (KOBE-899); the theme label `theme:<preset>` or `theme:custom #rrggbb`; the file's sha256, or `removed` for a removal or reset; never the bytes) | Site branding changed, one event per changed setting (KOBE-497, theming TH12); a reset records the default label per cleared setting. The chart-seeded defaults are recorded with the system as actor (KOBE-503) |
| `site.settings.updated` | site | `setting` (require_two_factor, audit_pii_retention_hours, kaiju_mcp_mode, kaiju_reads_per_minute, kaiju_writes_per_hour, git_connections, git_allowed_hosts, file_version_keep_versions, file_version_keep_days, smart_starters_allowed, context_starters_allowed, mcp_elicitation_timeout_minutes, agent_question_wait_minutes, agents_publish_min_orbit_score, dictation_provider, dictation_model_alias, mcp_resource_read_max_mib; rows from before the rename say kobe_mcp_mode, kobe_reads_per_minute and kobe_writes_per_hour), `value`, `hosts?`, `previous?`, `previousHosts?` | Site setting changed |
| `site.system_health.test_override` | site | `checks` (the check ids it names), `minutes` (how long it lasts; 0 when cleared or expired), `expired?` (true when it ran out: the runner removed it and re-ran those checks, system actor) | The test-only System health threshold override was set, cleared or expired (KOBE-931, KOBE-951; test installs with `systemHealth.testOverrides.enabled` only) |
| `site.tracing.updated` | site | `enabled`, `capture` (the Capture content switch), `endpointHost` (the collector's host and port, null without an endpoint), `headers` (set, cleared, kept), `headerNames` (names only; values are never recorded) | Tracing changed in Site console → System → Observability (KOBE-643) |
| `skill.access.changed` | team | `skillId`, `slug`, `access`, `previous` | A team skill's access mode changed: Available, On by default, Required (Team admins only) or Hidden (KOBE-316) |
| `skill.backup.failed` | team | `skillId?`, `version?` | The Workspace's skill backup could not push a version, or (without one) could not reach the repository; recorded on the first failure of a streak, never with names or the error (system; KOBE-1194) |
| `skill.backup.pushed` | team | `skillId`, `version`, `commitSha` | The Workspace's skill backup pushed a published version to git (system; KOBE-1194) |
| `skill.backup.removed` | team | `connectionId`, `hostRepoId` | A Workspace admin turned the Workspace's skill backup off; what was pushed stays in the repository (KOBE-1194) |
| `skill.backup.restored` | team | `draftId`, `connectionId`, `hostRepoId`, `commitSha` | A Workspace admin brought a skill back from the Workspace's backup as a private draft (KOBE-1195) |
| `skill.backup.set` | team | `connectionId`, `hostRepoId` | A Workspace admin chose the repository that the Workspace's published skills are backed up to (KOBE-1194) |
| `skill.blocklist.added` | site | `bundleHash` | Bundle hash put on the site skill blocklist (KOBE-81); the reason is stored with the entry, not here |
| `skill.blocklist.removed` | site | `bundleHash` | Bundle hash taken off the blocklist (KOBE-81) |
| `skill.catalog.blocked` | team | `skillId`, `name`, `addsRemoved` | A Team admin blocked a catalog skill in the team: members' adds removed, new ones refused (KOBE-338, SK25) |
| `skill.catalog.configured` | team | `skillId`, `name`, `semver`, `pinMode`, `access`, `deprecated`, `previous?` (`semver`, `pinMode`, `access`) | A Team admin installed a catalog skill or changed its version, pin mode or access (KOBE-315, SK25); Required included |
| `skill.catalog.copied_to_workbench` | team | `draftId`, `skillId`, `name`, `semver`, `origin` (kind connector, connectorId, uri, manifestHash) | An admin copied an approved connector skill to their Workbench: a detached draft that records its origin and never updates (KOBE-1020, Skills over MCP) |
| `skill.catalog.deprecated` | site | `skillId`, `name`, `replacementId`, `from?`, `byAdmin?` | A maintainer or Site admin deprecated a whole catalog skill, optionally naming its replacement (KOBE-340, SK31) |
| `skill.catalog.maintained` | site | `skillId`, `name` | An Unmaintained skill has an active maintainer again (KOBE-332) |
| `skill.catalog.pin_moved` | team | `skillId`, `name`, `from`, `to`, `pinMode`, `pinModeFrom?`, `runningFrom?`, `runningTo?`, `deprecated` | Move pin: the install now runs another version of the catalog skill (KOBE-337, SK25) |
| `skill.catalog.removed` | team | `skillId`, `name`, `origin` (team, default_tag), `optedOut`, `reasonGiven` | A Team admin uninstalled a catalog skill; on a Default skill that records a sticky opt-out (KOBE-314, SK7); the reason is stored, not here |
| `skill.catalog.rolled_back` | team | `skillId`, `name`, `from`, `to`, `pinMode`, `pinModeFrom?`, `runningFrom?`, `runningTo?`, `deprecated` | Roll back: the install returns to the version it ran before its last change (KOBE-337, SK25) |
| `skill.catalog.tags_changed` | site | `skillId`, `name`, `systemAdded`, `systemRemoved`, `topicAdded`, `topicRemoved`, `repoId`? | A Site admin changed a catalog skill's tags, or the tag's repository did (`repoId`, KOBE-1191); adding or removing Default queues a Default sync (KOBE-314, SK8) |
| `skill.catalog.team_request_dismissed` | team | `skillId`, `name`, `requests` | A Team admin dismissed the open requests for a catalog skill (KOBE-338) |
| `skill.catalog.team_requested` | team | `skillId`, `name` | A member asked the Team admins to install a catalog skill (Request for team, KOBE-338); the admins are emailed |
| `skill.catalog.unblocked` | team | `skillId`, `name` | A Team admin lifted the team's block of a catalog skill (KOBE-338) |
| `skill.catalog.undeprecated` | site | `skillId`, `name`, `to` (active, unmaintained) | A maintainer or Site admin undid a skill's deprecation; its replacement is cleared (KOBE-340) |
| `skill.catalog.unmaintained` | site | `skillId`, `name` | The last active maintainer was deactivated; Site admins are emailed (KOBE-332, system) |
| `skill.catalog_switches.changed` | team | `membersMayAddCatalog?`, `buildersMayInstallCatalog?`, `buildersMayPromote?` | A Team admin changed the team's catalog switches; only the changed ones (KOBE-316) |
| `skill.connector.added` | team | `skillId`, `name`, `connectorId`, `connectorName`, `semver`, `reason` (approved, connector_on, skill_back, turned_on) | The connector sync installed a connector skill in the Workspace, On by default at Track latest (system actor, KOBE-1019, Skills over MCP) |
| `skill.connector.name_conflict` | team | `skillId`, `name`, `connectorId`, `connectorName` | The connector sync skipped the Workspace: one of its own skills has the connector skill's name (system actor, KOBE-1019) |
| `skill.connector.opted_in` | team | `skillId`, `name`, `connectorId`, `connectorName` | A Workspace admin turned a connector skill on again here, clearing the Workspace's opt-out (KOBE-1019) |
| `skill.connector.opted_out` | team | `skillId`, `name`, `connectorId`, `connectorName`, `reasonGiven` | A Workspace admin turned a connector skill off in this Workspace: a sticky opt-out the connector sync keeps (KOBE-1019); the reason is stored, not here |
| `skill.connector.removed` | team | `skillId`, `name`, `connectorId`, `connectorName`, `reason` (connector_off, connector_removed, skill_gone, skill_rejected, skill_archived) | The connector sync removed a connector skill's install from the Workspace (system actor, KOBE-1019) |
| `skill.default.applied` | team | `skillId`, `name`, `change` (installed, converted, optout_cleared, moved, name_conflict), `semver?` | A Default sync or the new-team hook changed the team's install of a Default skill (system actor, KOBE-314) |
| `skill.default.major_moved` | site | `skillId`, `name`, `fromMajor`, `toMajor`, `semver` | A Site admin moved untouched Default installs to a new major (KOBE-314, SK6) |
| `skill.default.restored` | team | `skillId`, `name`, `semver` | A Team admin reinstalled a removed default, clearing the team's opt-out (KOBE-314, SK7) |
| `skill.default.sync_failed` | site | `skillId`, `name`, `kind`, `attempts`, `error` (code) | A Default sync job failed on every retry and was parked as failed; the queue moved on (KOBE-314) |
| `skill.default.synced` | site | `skillId`, `name`, `kind` (add, remove, move_major), `teams`, `masked`, `installed?`, `kept?`, `optedOut?`, `blocked?`, `nameConflicts?`, `converted?`, `optoutsCleared?`, `moved?` | A Default sync job finished across every team (system actor; counts only, left out when a team count among them is 1 or 2, SK26) |
| `skill.detached` | site | `skillId`, `name`, `fromSemver` | A Site admin's first edit of a Kaiju-shipped catalog skill detached it: the Kaiju seed stops publishing it and only records the shipped version (KOBE-495) |
| `skill.draft.created` | team | `draftId`, `name`, `startedFrom` (blank, template, thread, fork, upload, git), `parent?`, `fromThreadId?`, `via?` (tool), `runId?`, `toolCallId?`, `origin?` (kind, url, commit?, path?, fetchedSha256) | A member started a Workbench draft in the team, private to them until shared (KOBE-320, SK10) |
| `skill.draft.deleted` | team | `draftId` | A draft's author deleted it; its saved versions stay (KOBE-320) |
| `skill.draft.personalized` | team | `draftId`, `skillId`, `slug`, `semver`, `fromConversation`, `coEdited` | A draft was saved as its author's personal skill (every personal save, in the draft's team); the flags say what the author confirmed (KOBE-320, SK11) |
| `skill.draft.restored` | team | `draftId`, `draftRevision`, `restoredFrom`, `undo` | Someone who may edit a draft put its files back to a kept revision, by Undo or a restore; the result is revision `draftRevision` (KOBE-961) |
| `skill.draft.shared` | team | `draftId`, `shared` | A draft's author shared it with the team's Builders and Team admins, or stopped sharing (KOBE-320, SK11) |
| `skill.draft.updated` | team | `draftId`, `fromThreadId?`, `via?` (tool), `runId?`, `toolCallId?` | The draft's files were replaced from `/workspace/skills/<folder>/`: Save to Workbench again or `save_skill_draft` (KOBE-322, KOBE-442) |
| `skill.enablement.changed` | team | `kind` (personal, team, catalog), `skillId`, `name`, `enabled` | A member turned a skill on or off for themselves in the team (KOBE-316) |
| `skill.eval_cap.changed` | team | `cap` (`{usd}`, `{tokens}` or null) | A Team admin set or removed the team's monthly eval cap (KOBE-327) |
| `skill.eval_judge.changed` | team | `alias` (null: the team default) | A Team admin chose the team's eval judge, one of its enabled models; used when the Site's judge isn't enabled in the team (KOBE-326) |
| `skill.exported` | any | `scope` (team, personal, catalog), `skillId`, `registryVersionId?`, `name`, `semver`, `format` (portable, portable_evals, package), `sha256` | A version was downloaded as an export: a portable zip (with or without `evals/`) or a catalog version's full package; `sha256` names the exact bytes; team versions in the team view (KOBE-345, SK30) |
| `skill.kaiju.name_taken` | site | `name`, `semver`, `heldBySkillId` | One of Kaiju's own skills was not published because another Catalog skill already has its name, which keeps it (system actor, KOBE-1186); once per skill |
| `skill.kobe.published` | site | `skillId`, `name`, `semver`, `runtimeHash`, `created` | Kaiju published a version of one of its own catalog skills (the former built-ins) from the package set the server ships, at a server start (system actor, KOBE-317); `created`: new to this Site and tagged Default |
| `skill.maintainer.added` | site | `skillId`, `userId` | A maintainer or Site admin added a catalog skill maintainer (KOBE-332, SK24) |
| `skill.maintainer.removed` | site | `skillId`, `userId` | A maintainer or Site admin removed a maintainer; never the last (KOBE-332), except the rename migration removing maintainers from Kaiju's own skills (KOBE-831) |
| `skill.maintainers.reassigned` | site | `skillId`, `userIds` | A Site admin reassigned the maintainers (KOBE-332, SK24) |
| `skill.manifest.generated` | team | `draftId`, `skillId?`, `scope?`, `version?`, `semver?`, `model`, `from` (model, seed) | Kaiju drafted a kaiju.skill.yaml for a version without one, with the member's chosen model, into a new Workbench draft of theirs; metadata only, never the file's text (KOBE-564) |
| `skill.member_add.added` | team | `skillId`, `name`, `semver`, `pinMode` | A member added a catalog skill for themselves in the team: it loads only in their runs there (KOBE-338, SK25) |
| `skill.member_add.changed` | team | `skillId`, `name`, `semver`, `pinMode`, `previous` (`semver`, `pinMode`) | A member changed the version or pin mode of their own add (KOBE-338) |
| `skill.member_add.removed` | team | `skillId`, `name` | A member removed their own add (KOBE-338); adds a block removes are counted on `skill.catalog.blocked` |
| `skill.offer.changed` | team | `skillId`, `slug`, `offerToAll` | A team admin turned a team skill's "Offer to all agents" on or off (KOBE-297) |
| `skill.personal_switch.changed` | team | `disabled` | A team admin turned the team's personal skills off or on (KOBE-80) |
| `skill.promoted` | team | `skillId`, `scope`, `version`, `semver`, `registryVersionId`, `files`, `fixtures`, `fromConversation`, `requestId?`, `evalRunId?`, `evalFrom?` (`version` or `draft`: the scorecard's run, KOBE-991) | A version left the team for the Site Registry (KOBE-333, SK19) |
| `skill.promotion.confirmed` | team | `requestId`, `registryVersionId` | A Team admin confirmed a Builder's promotion; Kaiju submitted it (KOBE-333) |
| `skill.promotion.declined` | team | `requestId` | A Team admin declined a Builder's promotion (KOBE-333) |
| `skill.promotion.requested` | team | `requestId`, `skillId`, `version`, `semver` | A Builder asked to promote a team version; it waits for a Team admin (KOBE-333, SK19) |
| `skill.registry.settings_updated` | site | `changed` (registryTeamId, judgeAlias, submissionRules, evalLimits, importAllowlist, scanner, mirror), `registryTeamId?`, `judgeAlias?` | A Site admin changed the Registry settings (KOBE-330, SK20, SK21); never URLs or rule values |
| `skill.repo.activated` | site | `repoId`, `tagId`, `tag`, `commit`, `kept`, `lost` | A Site admin confirmed that the repository decides which skills have the topic tag; `lost` skills lost the tag and stay in the Catalog (KOBE-1191) |
| `skill.repo.added` | site | `repoId`, `tagId`, `tag`, `direction`, `url`, `branch`, `folder`, `signIn` | A Site admin gave a topic tag a repository; `signIn` says whether a token was stored, never the token (KOBE-1191) |
| `skill.repo.check_failed` | site | `repoId`, `host`, `error` | A check could not read a Skills Repo (`host_not_allowed`: its host is not in the egress ceiling); the first of a streak with that reason (system, KOBE-1188) |
| `skill.repo.checked` | site | `repoId`, `commit`, `new`, `newer`, `unchanged`, `conflicting`, `invalid`, `heldBack`, `gone` | A check of a Skills Repo found something else than the one before it: how many skills are in each state (system, KOBE-1188) |
| `skill.repo.direction_changed` | site | `repoId`, `tagId`, `direction` | A Site admin changed whether a topic tag gets its skills from its repository or is backed up to it (KOBE-1197) |
| `skill.repo.public_confirmed` | site | `repoId`, `url` | A Site admin confirmed that a topic tag's skills may go to a repository anyone can read, before the first push (KOBE-1197) |
| `skill.repo.push_failed` | site | `repoId`, `registryVersionId?`, `error` | A push to a topic tag's repository failed, for one version or for all; the first of a streak, and the error never holds the token (system, KOBE-1197) |
| `skill.repo.push_removed` | site | `repoId`, `name`, `commit` | A skill that lost the topic tag or was withdrawn was removed from the tag's repository in a new commit (system, KOBE-1197) |
| `skill.repo.pushed` | site | `repoId`, `registryVersionId`, `name`, `semver`, `commit` | An approved Catalog version of a tagged skill was pushed to the topic tag's repository (system, KOBE-1197) |
| `skill.repo.removed` | site | `repoId`, `tagId`, `tag`, `url` | A Site admin took the repository off a topic tag; its skills keep the tag (KOBE-1191) |
| `skill.repo.skill_approved` | site | `repoId`, `skillId`, `name`, `semver`, `commit`, `packageHash`, `created` | A Site admin approved a skill or an update from a topic tag's repository; it is published in the Catalog (KOBE-1192) |
| `skill.repo.skill_refused` | site | `repoId`, `name`, `semver?`, `commit`, `problem` | A check refused a Skills Repo's skill, once per skill, version and reason (system, KOBE-1188) |
| `skill.repo.skill_rejected` | site | `repoId`, `name`, `semver`, `commit`, `packageHash` | A Site admin rejected a version from a topic tag's repository: it and lower ones are not offered again (KOBE-1192) |
| `skill.repo.skill_updated` | site | `repoId`, `skillId`, `name`, `semver`, `commit`, `packageHash`, `created` | A Site admin published a skill of the Site Skills Repo with Update: exactly the package shown, and the commit it was read at; `created`: the Catalog had no such skill (KOBE-1189) |
| `skill.repo.updated` | site | `repoId`, `kind`, `url`, `branch`, `folder`, `enabled`, `signIn` | A Site admin changed a Skills Repo's address, branch, folder, sign-in or switch; `signIn` says what happened to the stored token (none, kept, set, removed, dropped with the old address), never the token (KOBE-1188) |
| `skill.rescan.suspended` | any | `skillId`, `slug`, `version`, `scope` (team, personal, catalog), `registryVersionId`?, `ruleSetVersion`, `reason`? | A rescan on a scanner rule-set change turned a version Block and suspended it pending review (KOBE-313, SK32; catalog versions, connector skills included, KOBE-1020); `reason: rescan_incomplete` when the rescan kept not finishing past the configured period (KOBE-781) |
| `skill.reset_to_kobe` | site | `skillId`, `name`, `fromSemver`, `shippedSemver` | A Site admin re-attached a detached Kaiju skill; the seed publishes the shipped version, which must be above every Site version (KOBE-495) |
| `skill.reviewed` | team | `skillId`, `slug`, `version`, `decision` (approved, rejected), `previous`, `flagged`, `verdict?` (pass, caution, block; KOBE-312), `acknowledged?` | A team admin decided a team skill version (KOBE-80); approving a Caution or Block scan needs its findings acknowledged |
| `skill.scan.override` | team | `skillId`, `slug`, `version`, `bundleHash`, `findings` (blocking count) | A Site admin approved a version the scan blocks (KOBE-312, SK32); the reason is the review note |
| `skill.tag.created` | site | `tagId`, `name` | A Site admin added a topic tag to the catalog vocabulary (KOBE-314, SK5) |
| `skill.tag.updated` | site | `tagId`, `name`, `status` (active, retired), `previousName?` | A Site admin renamed, retired or restored a topic tag (KOBE-314) |
| `skill.team.archived` | team | `skillId`, `slug`, `defaultSkillInstalled?` | A Workspace admin archived a team skill; a Default-tagged Catalog skill of the same name then installed there (`defaultSkillInstalled`) (KOBE-996) |
| `skill.team.deleted` | team | `skillId`, `slug`, `access` (before), `wasArchived`, `memberChoicesDropped`, `defaultSkillInstalled?` | A Workspace admin deleted (retired) a team skill: archived, out of every list and run, its name free, members' choices dropped; versions kept. Restorable for 30 days (KOBE-992) |
| `skill.team.renamed` | team | `skillId`, `from`, `to`, `defaultSkillInstalled?` | A Workspace admin renamed a team skill; a Default-tagged Catalog skill with the old name then installed there (`defaultSkillInstalled`) (KOBE-996) |
| `skill.team.replaced` | team | `skillId`, `slug`, `catalogSkillId`, `semver`, `access` | A Workspace admin replaced the team copy of a promoted skill with its Catalog version: the team skill archived, the Catalog skill installed with the same access, tracking the latest (KOBE-996) |
| `skill.team.restored` | team | `skillId`, `slug` | A Workspace admin restored a deleted team skill within 30 days; it comes back archived (KOBE-992) |
| `skill.team.unarchived` | team | `skillId`, `slug` | A Workspace admin unarchived a team skill (KOBE-996) |
| `skill.uploaded` | any | `skillId`, `scope` (team, personal), `slug`, `version`, `semver?` (KOBE-308), `bundleHash`, `bytes`, `files`, `source` (zip, skill_md), `findings?` (scanner finding count), `draftId?` (KOBE-320) | Skill bundle uploaded as a new immutable version (never its contents) |
| `team.context_starters_changed` | team | `enabled`, `deletedCached?` | A Workspace admin turned suggestions for attachments (context-aware starters) on or off (KOBE-1001, CS-4); turning them off deletes the Workspace's cached suggestions (count given) |
| `team.context_starters_hide_changed` | team | `hidden` | A member hid the suggestions for their attachments in this Workspace, or showed them again (KOBE-1001, CS-4) |
| `team.default_agent_changed` | team | `agentId` (null: the site default), `previousAgentId` | A team admin chose the team's default agent for new conversations from its roster, or went back to the site default (KOBE-571) |
| `team.smart_starter_curated` | team | `starterId`, `change` (hidden, unhidden, created, deleted) | A Workspace admin hid a generated Smart Starter suggestion or showed it again, or added or deleted a starter of their own wording (KOBE-896, SSD5); the id only, never the wording |
| `team.smart_starters_changed` | team | `enabled`, `deletedStarters?`, `deletedResources?` | A Workspace admin turned Smart Starters on or off (KOBE-893, SS2); turning it off deletes the generated starters and resource counts (counts given), an admin's own starters stay |
| `team.smart_starters_opt_out_changed` | team | `optedOut` | A member kept their conversations out of the Workspace's Smart Starters, or let them count again (KOBE-893, SS2); counted from the next refresh |
| `team.smart_starters_refreshed` | team | `trigger` (nightly, on_demand), `topics`, `starters`, `dropped`, `hidden`, `removed`, `resources` | A Smart Starters refresh replaced the Workspace's generated starters and popular resource counts (KOBE-894): nightly (system) or on demand (the admin); counts only, never a member or any wording. A failed refresh writes nothing and keeps the previous starters |
| `thread.agent_chosen` | team | `threadId`, `agentId`, `scope`, `version` | An agentless thread took the agent its owner picked, at its current version (KOBE-458) |
| `thread.agent_switched` | team | `threadId`, `agentId`, `scope`, `fromVersion`, `toVersion` | Thread pinned to another version of its agent (D19 one-click switch) |
| `thread.branch_summarized` | team | `threadId`, `runId` (the branch summary run), `outcome` (`completed`, `cancelled`, `budget_stopped`, `timed_out`, `interrupted`, or the error code), `focused` (whether a focus was given, never its text; absent when the system ended it) | The owner made another branch current and carried a summary of the branch left (CT11, KOBE-548); refusals before the run starts leave no row |
| `thread.bulk_trashed` | team | `count`, `threadIds` (at most 500) | Clean up moved the owner's ticked threads to Trash in one call (KOBE-902); one event per call, only the threads it moved |
| `thread.compacted` | team | `threadId`, `runId` (the compaction run), `outcome` (`completed`, `cancelled`, `budget_stopped`, `timed_out`, `interrupted`, or the error code), `focused` (whether a focus was given, never its text; absent when the system ended it) | The owner compacted the thread's Pi session with Compact now (CE15, KOBE-213) |
| `thread.connector_toggled` | team | `threadId`, `connectorId`, `enabled` | The owner turned a connector off or back on for one conversation (the composer's + menu, KOBE-451) |
| `thread.exported` | team | `threads`, `entries`, `memoryItems` | The user downloaded their threads in the team (Pi JSONL + Markdown zip, D18; counts only, KOBE-18; `memoryItems`: their own semantic memories in it, KOBE-649) |
| `thread.filed` | team | `threadId`, `from`, `to` (folder ids; null = no folder) | A member who may read the thread (owner, or D23/CE20 reader) filed it in a team folder or took it out of one (KOBE-534, TF3); only on a change |
| `thread.folder_attached` | team | `threadId`, `folderId` | The owner attached a shared folder to their conversation, or a fork took it over (KOBE-1208); not written for folders a conversation starts with because they are marked |
| `thread.folder_detached` | team | `threadId`, `folderId` | The owner detached a shared folder from their conversation, a marked one included (KOBE-1208) |
| `thread.forked` | team | `threadId` (the fork), `sourceThreadId`, `projectId`, `entries` (count copied) | New private thread copied from a thread the caller may read (D23) |
| `thread.model_changed` | team | `threadId`, `from`, `to` (aliases; null = the team default) | The thread's owner chose another model for its next runs (KOBE-44) |
| `thread.moved` | team | `threadId`, `from`, `to` (project ids; null = no project) | The owner moved the thread to another project or out of one (CE19, KOBE-220); a thread shared to its old project is also unshared (`thread.sharing_changed`) |
| `thread.purge_requested` | team | `threadId` | The owner chose "Delete forever" in Trash (D18): the thread leaves Trash at once; purged now unless a legal hold keeps it (KOBE-18) |
| `thread.purged` | team | `threadId`, `entries`, `runs`, `events`, `blobs`, `appResults?` | One thread hard-deleted at its owner's request, with counts of what went with it (KOBE-18) |
| `thread.restored` | team | `threadId` | Thread restored from Trash |
| `thread.sharing_changed` | team | `threadId`, `projectId` (null outside a project), `shared`, `visibility` and `from` (private, project, team; `from` since KOBE-221) | The owner shared the thread with its project or the team, changed the scope, or revoked it (`visibility` private) (D23, CE20) |
| `thread.transcript_exported` | team | `threadId`, `entries` | The owner downloaded one conversation as Markdown (`/export`, KOBE-450; a count only, never its text) |
| `thread.trashed` | team | `threadId` | Thread moved to Trash (D18 soft delete) |
| `thread_folder.created` | team | `folderId`, `name`, `parentId` (null = top level) | A member created a team thread folder (KOBE-534, TF4) |
| `thread_folder.deleted` | team | `folderId`, `name`, `folders` (subfolders deleted with it), `threads` (threads taken out of the deleted folders) | A member deleted a team thread folder and its subfolders; their threads go back to no folder |
| `thread_folder.moved` | team | `folderId`, `from`, `to` (parent ids; null = top level) | A member moved a team thread folder; a position change alone is not audited |
| `thread_folder.renamed` | team | `folderId`, `from`, `to` (names) | A member renamed a team thread folder |
| `workspace.file_deleted` | team | `userId`, `files`, `bytes` | The user deleted a file or folder of their own workspace in the file browser; tombstoned in the manifest, refused under a legal hold (KOBE-148; counts only) |
| `workspace.file_downloaded` | team | `userId`, `bytes` | The user downloaded a file of their own workspace in the file browser, or opened one (or an HTML proposal to one, KOBE-873) in a frame (KOBE-148; never the file name) |
| `workspace.file_moved` | team | `userId`, `files`, `bytes` | The user moved or renamed a file or folder of their own workspace in the file browser (one manifest transaction; under a legal hold it answers as usual and the old paths are kept aside; KOBE-304; counts only) |
| `workspace.file_saved` | team | `userId`, `bytes` | The user saved an edited file of their own workspace from the file editor (KOBE-462; never the file name or content) |
| `workspace.file_shared` | team | `userId`, `sharedId`, `bytes` | A workspace file was copied to a durable shared object (`share_file`, KOBE-54) (KOBE-27) |
| `workspace.file_uploaded` | team | `userId`, `bytes`, optional `area` (`drop`, `artifact`), `artifactId`, `version` | The user uploaded a file into their own workspace in the file browser (KOBE-148), dropped one on the rail (`area: drop`, KOBE-199) or copied an artifact version with Edit as file (`area: artifact` with its ids, KOBE-485); never the file name or content |
| `workspace.folder_created` | team | `userId` | The user created an empty folder in their own workspace with New folder in the Workspace Rail (the folder is kept by an empty `.keep` file; KOBE-1133; never the folder name) |
| `workspace.integrity_failed` | team | `sandboxId`, `userId`, `failures` | A sandbox uploaded bytes that did not hash to their name; nothing stored (KOBE-27; system; one row per minute per sandbox, `failures` counts every mismatch since the last row) |
| `workspace.purged` | team | `userId`, `blobs`, `bytes`, `tombstones` | Unreferenced workspace blobs and old tombstones purged from S3 and the manifest (counts only) (KOBE-27; system) |
| `workspace.restored` | team | `sandboxId`, `userId`, `files`, `bytes`, `durationMs` | A sandbox restored its `/workspace` onto an empty volume from the durable S3 copy (rebuild; counts reported by the sandbox) (KOBE-27; system) |
| `workspace.sync_conflict` | team | `userId`, `conflictId`, `threadId?`, `runId?` | The sandbox's sync kept the member's version of a file and moved the agent's unsynced edit to a conflict copy; the thread and run that last wrote it, when any (KOBE-492; system, reported by the member's sandbox; ids only, never a name, hash or content) |
| `workspace.upload_refused` | team | `userId`, `reason` (file_too_large, message_too_large, quota_exceeded), `bytes` | An upload was refused; `bytes` seen so far (KOBE-143; counts only) |
| `workspace.upload_scan_refused` | team | `userId`, `reason` (scan_rejected, scan_unavailable), `bytes` | The virus scan rejected an upload, or ClamAV was unreachable while scanning is on; the object was deleted (KOBE-146; no name, content or signature) |
| `workspace.upload_stored` | team | `userId`, `fileId`, `threadId?`, `bytes` | A file was uploaded and stored (KOBE-143; no name or content) |
| `workspace.uploads_expired` | team | `files`, `bytes` | Uploads not attached to a thread within the orphan window were deleted (KOBE-143; system; counts only) |

<!-- prettier-ignore-end -->
<!-- audit-events:end -->

**Never recorded:** passwords and password hashes, session, reset, invitation and approval tokens,
TOTP secrets and codes, backup codes, passkey material, cookies, API and provider keys, connector
credentials, injected headers, prompts, system prompts, agent definitions, message and thread
text, tool inputs and outputs, file contents, memory, artifact contents, and free-text error
messages. Failure reasons are error codes. A failed sign-in with an unknown email doesn't store
that email, because people sometimes type their password into the email field. Invitations are
recorded by invitation id, not the invitee's email (personal data in a log that can't be edited);
site invitations keep the email in `invitations`.

**Egress connections (KOBE-38).** The egress proxy writes `egress.connection` rows (system
actor) for every sandbox connection it handles, aggregated per (team, user, sandbox, host, port,
outcome, reason) over a 60-second window (`KAIJU_EGRESS_AUDIT_FLUSH_MS`): each connection is
counted in exactly one row, with its bytes. Outcomes: `allowed`, `blocked` (`not_enabled`,
`not_in_ceiling`, `forbidden_address`, `sni_mismatch`, `invalid_target`, `port_not_allowed`,
`plain_http`, `connection_limit`, `inactive_member`) and `failed` (`dns_failure`, `upstream_unreachable`,
`policy_unavailable`). Header injection (KOBE-39) adds `headers_required` (blocked: a CONNECT to a
domain with injected headers, which must be reached over `http://`), and the failures
`upstream_tls`, `upstream_timeout`, `request_too_large`, `response_too_large`; plain-HTTP requests
the proxy upgraded to HTTPS carry `upgraded: true` (one row per key and window, like tunnels).
Requests without a valid session token have no team and are only logged by
the proxy. Each connection is also logged individually (JSON on stdout) for SIEM forwarding.
Each sandbox may add a limited number of distinct hosts per window (burst 32, then one every 2 s);
beyond that its connections are counted in one row with `aggregated: true` and no `domain`, so
a flood of random host names cannot flood the audit chain.

**MCP tool calls (KOBE-58).** The MCP proxy asks the server about every `tools/call`; the server
records the decision as `mcp.tool_call` (actor: the sandbox's user) before the proxy forwards an
allowed call, and refuses the call if the row cannot be written. `reason` is the deciding policy
reason code (`approval_granted` when a signed approval was verified and consumed; `approvalId`
names it, and KOBE-37's `approval.consumed` is written with the consume); `approvalFailure`
(`no_approval`, `bad_mac`, `expired`, `not_consumable`, …) says why an approval did not authorise
a call that needed one. An allowed call's `credential` (KOBE-449) says which key the proxy attaches:
`none`, the member's own grant (`member`) or the KOBE-303 site-wide key (`site`); the connector's
mode decides, and the key itself is never recorded. Tool inputs and results are never recorded. Denied calls are recorded at
most a burst of 20, then one per 3 s, per sandbox (the rest are logged by the server), so a looping
agent cannot flood the chain.

**Team exposure (KOBE-106).** Before the policy engine runs, the server refuses a call to a connector the
team has not enabled (`connector_not_enabled`), to a drifted tool (`tool_drifted`) and to a tool outside
the team's exposure (`connector_exposure`: `read_only` admits only `readOnlyHint` tools, so unannotated
tools are out; `custom` only the ticked ones), each as a denied `mcp.tool_call`. A `tools/list` for a
not-enabled connector is recorded as `mcp.list_refused`.

**Personal data recorded:** user ids, team and agent names, and each request's client address and
user agent. The address and user agent are erased after a configurable period (default 12 hours;
Chris, 2026-10-03): see [IP and user agent](#ip-and-user-agent).

**Legal hold events** are site scope: holds are confidential (the team's admins may be the
people held), so the team's audit view doesn't show them, and no event names the held user or the
team, scope or reason (a held site admin reads this log; the hold row keeps all of it, and
site admins resolve `holdId` in the console).

**Not recorded on purpose:** reads of the audit log; the normal `checking → verified` isolation
state at every replica start; and anything before first-run setup, so that a site about to be
restored stays empty. Better Auth's own writes (sign-in, credential changes) are recorded right
after the endpoint finishes, in a transaction of their own, because Better Auth owns those
transactions. A failure to record them is logged at error level and doesn't fail the request.
`kaiju backup` is not recorded in the database, because the backup role is read-only. `kaiju
restore` is recorded.

## Recording events (developers)

```ts
import { recordAudit } from "../audit/record.js"; // services/server

await withTeam(db, teamId, async (tx) => {
  // ... the action's writes ...
  await recordAudit(tx, {
    action: "identity.member.removed",
    teamId,
    target: { userId, role },
  });
});
```

- **Same transaction, last write.** Pass the action's transaction (`KaijuTx`). `audit()` doesn't
  accept the pool. Append last, because the chain lock is held until commit.
- **Actor.** In a signed-in request the actor is the session user. Middleware sets it for the whole
  request (`auditUserContext`), so store functions don't pass it. Unauthenticated routes (Better
  Auth, setup) and code outside requests (jobs, the scheduler, the isolation gate) pass `actor`
  explicitly. Use `{ kind: "system", id: null }` (`SYSTEM_ACTOR`) for the platform, and
  `{ kind: "agent", id: agentId }` for an agent acting in a run. With no actor, the write throws and
  the action rolls back.
- **No transaction to join** (reads such as export, observations, Better Auth): use
  `recordAuditAfter(db, event)`. It never throws.
- **Anyone-can-trigger events** (unauthenticated attempts): go through `AuthAttemptAudit`
  (`deps.authAttempts`), which aggregates them per window. Never write one row per request for
  something an anonymous client controls.
- **Busy chain:** a write that can't get the chain lock throws `AuditBusyError`; the API maps it to
  503 `audit_busy`. Set your own `SET LOCAL lock_timeout` first if the action needs a shorter one.
- **New events:** add the action to its area's file in `events/` with the smallest target that
  identifies the object (ids, enums, counts, short labels), add its row (`fields`, `when`) in name
  order to the area's `events/<area>.doc.ts` (the typecheck fails without one), regenerate the
  table above (`pnpm --filter @kaiju/db build && pnpm --filter @kaiju/db audit:doc`), and test it.
  Never rename or reuse a published action.

### What later tickets must record

History of what each ticket was to record, kept for context (the work is on `main`). The names
are the ones suggested when the tickets were written: where one differs from the table above
(`tool.called` is `mcp.tool_call`; `skill.published`, `skill.blocked` and
`sandbox.volume_purged` have no event of that name), the table above is authoritative. A new
feature records its actions in the transaction that performs them, as under
[Recording events](#recording-events-developers).

| Ticket                        | Actions to add (suggested names)                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| KOBE-18 retention             | Done: `retention.policy.changed`, `retention.maximum.changed`, `retention.purged`, `retention.compacted`, `retention.blobs_deleted`, `thread.purge_requested`, `thread.purged`, `thread.exported` (see the table above). KOBE-28 calls `purgeDepartedMember()` (services/server `retention/index.ts`), audited as `retention.purged` with reason `offboarding`.                                                           |
| KOBE-19 export / SIEM         | Done: `audit.exported` (`from`, `to`, `format`, `rows`). Export pages with `listAuditEvents({ after })` (ascending keyset) and forwards `head` from `verifyAuditChain` as the anchor.                                                                                                                                                                                                                                     |
| KOBE-23/25/28 sandbox         | `sandbox.created` and `sandbox.destroyed` (isolation enforcement) exist (KOBE-22); `sandbox.hibernated`/`.woken` (KOBE-25). Add offboarding destroy (`reason` value) and `sandbox.volume_purged` (`sandboxId`, `userId`). Never pod logs.                                                                                                                                                                                 |
| KOBE-53/54/57 workspace       | KOBE-27 records `workspace.restored`, `.file_shared`, `.purged`, `.integrity_failed` and push refusals (`sandbox.limit_exceeded`). Server writes into a workspace (`putServerFile`/`deleteServerFile`) take the caller's transaction: record the upload, file-browser delete or project-file change there (e.g. `workspace.file_uploaded`, `workspace.file_deleted`, `project.file_added`), never file names or contents. |
| KOBE-30/31 runs               | Done: `run.cancelled`, `run.retried`, `run.budget_stopped`; KOBE-24 records `run.interrupted`. Run starts are not audited: one per message, and every audit write serializes on the chain lock.                                                                                                                                                                                                                           |
| KOBE-33 search                | Nothing per query. Queries are content.                                                                                                                                                                                                                                                                                                                                                                                   |
| KOBE-36/37 approvals          | Done (KOBE-37): `approval.requested`, `.decided`, `.expired`, `.consumed`, `.rejected`; remember-rules record `policy.rule.created` (scope `user`) in the deciding transaction. **Tool calls**: `tool.called` with tool name, risk and decision, never input or output.                                                                                                                                                   |
| KOBE-38/39 egress             | KOBE-38 records the ceiling and enablement (`egress.ceiling.*`, `egress.domain.*`) and aggregated `egress.connection` rows from the proxy. Done (KOBE-39): `egress.request.created`, `.decided`, `egress.header.set` / `.cleared` (domain and header names, never values).                                                                                                                                                |
| KOBE-42/44 models and budgets | KOBE-40 records `models.provider.*`, `models.catalog.changed`, `models.team.changed`; KOBE-44 adds `models.provider.models_refreshed`. KOBE-42: `models.budget.changed`, `models.budget.reached` (system).                                                                                                                                                                                                                |
| KOBE-47 agents and skills     | (KOBE-46 recorded `agent.published`, `.rolled_back`, `.archived`, `.unarchived`, `thread.agent_switched`.) `skill.published`, `skill.reviewed` (`decision`), `skill.blocked` (`contentHash`).                                                                                                                                                                                                                             |
| KOBE-59–61 connectors         | Done: `mcp.connector.registered`, `.pinned`, `.drift`, `.reapproved` (KOBE-101–103), `mcp.connector.team_changed` (KOBE-104), `mcp.grant.added`, `.replaced`, `.removed` (KOBE-108; never credentials), `mcp.grant.refused` (KOBE-109).                                                                                                                                                                                   |
| KOBE-64 schedules             | `schedule.created`, `.paused`, `.deleted` (`scheduleId`, `agentId`).                                                                                                                                                                                                                                                                                                                                                      |

## Export and forwarding

**Export (KOBE-19).** `GET /v1/site/audit/export?format=csv|jsonl&since=&until=[&teamId=]`
(site Owner/Admin: the whole log, with `ip`, `user_agent`, `prev_hash` and `hash`) and
`GET /v1/team/audit/export?format=csv|jsonl&since=&until=` (team admins: the team view, without
those four fields; every page is read inside `withTeam()`). `since` and `until` filter on `at`
(both inclusive, ISO date-times, optional). The response is a download streamed page by page (200
rows per read, keyset on `seq`), so memory does not grow with the range. Rows are in `seq` order.
CSV is RFC 4180 with CRLF; `target` is one JSON cell, and text cells starting with `= + - @` get a
leading `'` so spreadsheets do not run them. JSONL has one event per line, shaped like the read
API. At most 6 exports a minute per admin. Every export is recorded as `audit.exported` with the
number of rows sent.

**Forwarding (KOBE-19).** Off by default; Helm values `auditForwarding.syslog` (RFC 5424 over TCP
or TLS, octet-counted frames, APP-NAME `kaiju-audit`, MSGID the action, structured data
`[kaiju@<PEN> seq id team actorKind actor hash]`, body the event as JSON) and `auditForwarding.otlp` (OTLP/HTTP logs, JSON
encoding; the action is the log body, fields are `kaiju.audit.*` attributes; auth headers from a
Secret). Both carry the same fields as the site export, including the chain hashes.

- **What is forwarded (KOBE-676, SM20).** Every event, in the Site view: a Workspace event
  (`teamId` set) carries only the `target` keys `GET /v1/site/audit` shows (the same
  `siteViewEvent` in `services/server/src/audit/site-view.ts`; see
  "Site view of Workspace events" under [Reading the log](#reading-the-log)): no thread, entry, run, pass,
  candidate, suggestion, tool-call, approval, artifact or eval-case ids, no per-thread counts, no
  thread folder ids or names and no `viaAgent` record. Site-level events are forwarded as stored.
  The full record of a Workspace event stays in that Workspace's own audit log (Team console ›
  Audit view, `/v1/team/audit` and its export) and in the database.
- **Integrity of forwarded events.** The forwarder signs nothing of its own. `hash` and
  `prev_hash` are the stored row's chain values, so in the SIEM each event's `prev_hash` still
  equals the previous event's `hash` (gaps and re-ordering show) and the anchored head can be
  compared. A Workspace event's `hash` covers the stored row, not the trimmed target, so it can't
  be recomputed from the forwarded payload: recompute the chain with
  `GET /v1/site/audit/integrity` (or Site console › Audit log › **Verify chain**).

- **Cursor.** Each destination keeps its last delivered `seq` and its health in
  `site_settings['audit.forward.<destination>']`. It advances only after the collector accepted
  a batch, so a failure or a crash repeats a batch and never skips one: de-duplicate on the event
  `id`. A destination enabled for the first time starts at the newest event; use the export for
  history.
- **One replica.** A sweep every 15 s on every server replica, under a session advisory lock.
- **Failures.** The wait before the next attempt doubles from 5 s up to 15 min; the failure count,
  the last error (status or connection error, never the URL or headers) and the next attempt are
  kept. `GET /v1/site/audit/forwarding` (site admins) reports per destination `status`
  (`ok`, `retrying`, `failing` from 5 failures in a row, `pending`), `behind` (events not yet
  delivered), `lastSuccessAt`, `lastError`, `nextAttemptAt`.
- **Errors never carry credentials (KOBE-182).** Before an error is stored or logged, every
  configured secret (OTLP header values, URL user and password) becomes `[redacted]`, every URL
  keeps only `scheme://host[:port]` (userinfo, path and query become `[redacted]`), and
  `Bearer`/`Basic` credentials go. The health view applies the same full pass on read, so errors
  stored by an older release are covered too.
- **Admin console (KOBE-182).** Site console → System → _Audit forwarding_ shows the same per
  destination: status, events behind, events delivered, last delivery, next attempt and the last
  error.
- **Enterprise number (KOBE-182).** The SD-ID is `kaiju@<PEN>`, the PEN from
  `auditForwarding.syslog.enterpriseNumber` (env `KAIJU_AUDIT_SYSLOG_ENTERPRISE_NUMBER`; digits, no
  leading zero, at most 10; anything else fails at install and at startup). The default, `32473`, is
  the number RFC 5612 reserves for documentation: an organisation with its own registered IANA
  Private Enterprise Number should set it. Match SIEM rules on the APP-NAME `kaiju-audit` and the
  MSGID, not on the SD-ID, so changing the number does not break them.
- **TLS and a private CA (KOBE-182).** The collector's certificate is verified against the server's
  trust store: the public CAs, plus a private CA from `server.extraCaBundle`. Name one Secret
  (`secretName`) or one ConfigMap (`configMapName`, e.g. one filled by trust-manager) and the `key`
  holding the PEM certificates (default `ca.crt`); the chart mounts that key read-only at
  `/etc/kaiju/extra-ca/ca-bundle.pem` on the server and sets `NODE_EXTRA_CA_CERTS` to it, so the
  private CA is trusted in addition to the public ones (OTLP, OIDC and S3 over TLS benefit too).
  Node reads the bundle only at start: restart the server (`kubectl rollout restart`) after
  rotating it.

  ```yaml
  server:
    extraCaBundle:
      secretName: siem-ca # kubectl create secret generic siem-ca --from-file=ca.crt=./ca.pem
  auditForwarding:
    syslog:
      enabled: true
      host: siem.example.test
      port: 6514
      tls: true
  ```

## Reading the log

| Endpoint                       | Who                              | Notes                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/site/audit`           | Owner, Admin (`site.audit.read`) | Filters: `action`, `category` (the first segment of an action: agent, approval, audit, auth, egress, governance, identity, mcp, memory, models, platform, policy, project, retention, run, sandbox, schedule, site, skill, thread, thread_folder, workspace; the historical `install` matches `site`), `actorId`, `teamId`, `since`, `until` (ISO). `limit` 1–200 (50). |
| `GET /v1/team/audit`           | Team admin (`team.audit.read`)   | Same filters except `teamId`; only the active team's events; no `ip`, `userAgent`, `prevHash` or `hash`.                                                                                                                                                                                                                                                                |
| `GET /v1/site/audit/integrity` | Owner, Admin (3 per minute)      | `{ ok, checked, head: { seq, hash }, problem?, anchor: { seq, hash, at, mac } }`: a full-chain check plus the attested head                                                                                                                                                                                                                                             |

**Site view of Workspace events (KOBE-666, SM20).** `GET /v1/site/audit`, `GET /v1/site/audit/export` and SIEM forwarding
(KOBE-676) are inside the Site wall: an event with a `teamId` shows only the
`target` keys on the allow-list in `services/server/src/audit/site-view.ts`
(`SITE_VIEW_TARGET_KEYS`). Thread, entry, run, pass, candidate, suggestion, tool-call, approval,
artifact and eval-case ids, per-thread counts (`entries`, `summarised`, `replied`, `skillHints`,
`focused`), `fromConversation`, thread folder ids and names, and the `viaAgent` record are dropped
(`SITE_HIDDEN_TARGET_KEYS`), and so is any key not yet classified: a new target key stays hidden
from the Site until it is added to one of the two lists (`site-view.test.ts` fails until it is).
Site-level events (`teamId` null) are unchanged. The Workspace's own log (`/v1/team/audit` and
its export) and the database rows keep the full record; `hash` in the site export and in forwarded
events covers the stored row, so verify the chain with `GET /v1/site/audit/integrity`. The Site
console's Audit log page says so above the events. The KOBE-406 wall probe reads every page of the
site log, both export formats and every forwarded event (the events a destination receives and
their syslog and OTLP encodings).

Pages are newest first: pass `nextCursor` back as `before`. Pass `after` (for example `after=0`)
to page oldest first, as an export does. Unknown parameters return 400.

In the web app, site admins read the log in the Site console under **Audit log** (filters by
action, category, actor, team and time; **Verify chain** runs the check on request and shows the
result and when it ran; the IP and user agent are shown only until the erasure period has
passed), and team admins under the Team console's **Audit view** (KOBE-291).

Sandbox security events are team rows, so both views show them: for example a tampered Pi
runtime is `GET /v1/site/audit?action=sandbox.runtime_tampered` (or `category=sandbox`), and the
same filter on `/v1/team/audit` for the team's admins (KOBE-271).

## IP and user agent

Each event records the request's client address and user agent. They are kept for a configurable
period, **12 hours by default** (site setting `auditPiiRetentionHours`, 1-8760 hours, in the
site console's Settings or `PUT /v1/site/settings`; every change is recorded as
`site.settings.updated`). After that a background job sets `ip`, `user_agent` and `pii_salt` to
NULL and records `audit.pii_erased` with counts only. The rows themselves are kept forever, and
the chain still verifies. Data under an active [legal hold](#legal-hold) keeps its values until
the hold is released.

**How the chain survives erasure (chain v2, KOBE-17).** The row hash no longer covers the values:

```text
pii_commitment = sha256("kobe.audit.pii.v1" \n pii_salt \n [id, host(ip), user_agent])
hash           = sha256("kobe.audit.v2" \n prev_hash \n [seq, id, at, team_id, actor_kind,
                         actor_id, action, target, pii_commitment])
```

The salt is 64 hex characters (244 random bits), assigned by the database with the commitment;
both are null when a row has neither value. While the values are present, the verifier checks them
against the commitment, so an edited address is still detected. Erasure removes the values and
the salt together; the commitment stays and, without the salt, reveals nothing about them. An
unsalted hash of an address would not do: IPv4 is small enough to search. Only host addresses are
stored (constraint `audit_log_ip_host`), so `host(ip)` loses nothing.

**Who may erase.** Only the `audit_log_erase_pii` trigger's single allowed change gets through, for
every role including the owner: `ip`, `user_agent` and `pii_salt` set to NULL together, nothing else
changed, on a row older than the setting (read by the database, clamped to 1-8760 hours), not under
legal hold (SQLSTATE `KH001`), and for a v1 row only 24 hours after the seal (below). The app role
holds `UPDATE` on those three columns only. A superuser can still erase early; that loses
information but can't change any other field undetected.

**The job.** Every server replica runs it every 10 minutes; a try-lock lets one work at a time.
It walks the log by `seq` from a stored position (`site_settings['audit.pii_sweep_seq']`) in
pages of 5000 rows (at most 100 pages a run), erases the due rows, moves past held rows, and stops
at the first row still inside the period: each row is read about once, and held rows are not
re-read every run. Releasing a hold resets the position (the `legal_holds_guard` trigger), so the
rows it kept are erased on the next run. **After `kaiju restore`** the job is paused for 24 hours
(`audit.pii_sweep_resume_at`): holds are as of the backup, so re-place any placed since then
within that time (the CLI says so).

**Rows chained before the upgrade (v1, `hash_version` NULL).** Their stored hashes cover the raw
values, and stay untouched, so every head anchored before the upgrade (server log, SIEM, signed
backup manifests, `--expect-audit-head`) stays valid. The migration changes no row (see the time
budget below). After it, the server verifies the v1 rows strictly and appends
`audit.chain.upgraded { throughSeq, rows, seal }` with a running seal over all of them:
`seal_n = sha256("kobe.audit.seal.v1" \n seal_{n-1} \n hash_n \n sha256(v2 form of row n))`. The
append trigger admits that event only from the system, only once, and only carrying the seal it
recomputes itself over the v1 rows after verifying them (before taking the chain lock, so other
appends don't wait while it reads them): the app role can't forge or pre-empt it, nor seal a
broken chain. A v1 row may be erased only once that event is **24 hours old**: by then replicas of the previous
release, whose verifier recomputes v1 hashes, are gone, so no false integrity alert. Once a v1
row's values are erased its v1 hash can no longer be recomputed; the verifier then accepts it only
under a valid seal (which covers every field but the raw values, and its stored hash) and checks
its `prev_hash` link. A new site has no v1 rows, no seal and no event. Verifying from a later
seq (incremental checks) can't recompute the seal; the full check (`/integrity`, restore) starts at
seq 1.

**Migration time budget.** Postgres runs all pending migrations in one transaction, holding
`audit_log`'s ACCESS EXCLUSIVE lock from the first `ALTER TABLE` to COMMIT, and the previous
release keeps serving meanwhile. The KOBE-17 migrations therefore do no work proportional to the
log: the new columns are nullable without defaults (catalog-only), the constraints are `NOT VALID`
(no scan; existing rows satisfy them by construction, new and changed rows are checked), no index
is built, and nothing is verified or sealed. Measured: 128 ms for all three migrations on a
100,000-row log; the test `audit-upgrade.db.test.ts` asserts that no row version, table file or
index changes.

**If the chain is broken.** The upgrade isn't blocked by it (the migration doesn't read rows). The
seal is never written over a broken v1 chain: the server logs `audit chain verification failed …
not sealed` at error level (retried daily), `GET /v1/site/audit/integrity` names the first bad
row, and those v1 rows keep their IP addresses. Runbook: treat it as an integrity incident; compare
with the heads anchored off the box (server log, SIEM) to find when it happened; restore from a
backup taken before it if the log must be whole, or record the finding (ticket, incident report)
and keep the log as evidence. There is no switch to seal a broken chain: sealing it would make the
break undetectable once its rows are erased.

**Rolling upgrade.** `audit_log_canonical(row)` returns the v1 or v2 form by `hash_version`, so a
previous release's replicas, which hash its output, keep verifying new rows during the rollout.
**Rolling back** to a release before KOBE-17 after v1 rows were erased is not supported: its
verifier reports them as tampered. Roll forward instead.

**Copies outside the live rows.** An erased value stays in dead row versions until autovacuum
reclaims them, and in WAL, WAL archives and replicas for as long as those are kept. Size WAL
archive retention like backups. Erasure updates rows, so it adds index churn proportional to the
rows erased (autovacuum handles it).

**Backups.** A backup holds the values that were present when it was taken, salts included.
Keep backups no longer than the privacy period requires. A restore loads rows verbatim and
verifies the chain with `audit_log_chain_problem()` (the SQL twin of `verifyAuditChain`).

## Legal hold

A legal hold (spec D18, KOBE-17) suspends every purge of a team's data, or of one user's data in a
team, and the erasure of IP addresses and user agents. For audit rows a hold covers the rows of the
held team (`team_id`) and every row whose actor is a held user (their sign-ins too). Site admins
place and release holds in the console (`/v1/site/legal-hold`); both need a second site
admin, as for break-glass. The `governance.legal_hold.*` events above record every step.

**A hold on a Workspace in deletion keeps what is left** (spec delete-workspace D10). A requested
or active hold that covers a Workspace (on it, on one of its members, or Site-wide) refuses its
deletion request and approval; during the 30-day grace period it keeps the Workspace pending and
read-only, and once released someone the approval rule allows must confirm again; while the
deletion job runs, every batch takes the legal-hold lock first, so the job halts between two
batches (`governance.workspace_deletion.halted`, reason `legal_hold`) and deletes nothing more.
Rows already deleted are gone; nothing else is deleted until the hold is released and the deletion
is confirmed again (`governance.workspace_deletion.resumed`). The audit log itself is never part of
a deletion: a deleted Workspace's rows stay, readable in the Site log.

## Anchoring the chain

The chain is unkeyed: whoever can rewrite rows (a superuser, or the owner after disabling the
triggers) can recompute every hash after them. What they can't change is a head already copied
somewhere else, so Kaiju makes copies:

- **Server log.** Every server replica logs `audit chain head` with `auditHead: { seq, hash, at,
mac }` at startup and every 5 minutes (all replicas; the lines are the same apart from `at`).
  Before each line it verifies the rows appended since its previous head and that the previous head
  is unchanged; a break is logged at error level as `audit chain verification failed`. **Ship the
  server log off the cluster** (log collector) and alert on that error. SIEM forwarding (KOBE-19)
  sends no anchor lines of its own: forwarded events carry `hash` and `prev_hash`, so the head is
  the last event's.
- **MAC.** `mac` is HMAC-SHA256 over `seq:hash` under a key derived from the auth secret (a
  Kubernetes Secret, never in the database), so a database-only attacker can't mint an anchor for
  a head they invented. Verify one with `anchorMac(anchorKey(authSecret), seq, hash)`.
- **Backups.** The signed backup manifest records the snapshot's head, and `kaiju restore` requires
  the restored chain to end there. `--expect-audit-head <seq>:<hash>` additionally requires a head
  you recorded earlier (from the log or a SIEM) to be in the restored chain.

**Decision: no keyed hash in the database.** Making each row's hash an HMAC would mean the key
enters the database session on every insert (where the owner role and statement logs can see it),
or a SECURITY DEFINER path, which Kaiju doesn't allow. Attesting heads in the server, with a key the
database never sees, gives the same protection for anchored heads at no per-row cost.

## Operations

- **Integrity:** ship the server log's `audit chain head` lines off the box and alert on `audit
chain verification failed`. `GET /v1/site/audit/integrity` runs a full check on demand and
  returns the attested head.
- **Backup:** `audit_log` is backed up like every table, and the restore loads its rows verbatim
  (`seq`, hashes, salts and commitments included) with triggers disabled for the load only. It then
  appends `platform.restore.completed` in the same transaction, after the triggers are back, so the
  chain continues. Before that, still inside the transaction, it **verifies the whole restored
  chain** with `audit_log_chain_problem()` (gaps, `prev_hash` links, every row's hash, commitments,
  the v1 seal), checks that it ends at the head the signed manifest
  recorded and, with `--expect-audit-head`, that it contains the head you recorded. Any problem
  rolls the whole restore back. The restore event records the operator (`--operator`, default the
  OS user) and the restored head, and the CLI prints the final head: record it. The append-only
  triggers and grants are the release's own (restore never touches schema or grants).
- **Restore into a new site:** a restore refuses a database that already has audit rows.
  Before first-run setup, Kaiju records only failed sign-ins (for example a scanner trying
  `/api/auth/sign-in/email`). If the restore reports `audit_log` as non-empty, reinstall the target
  database and scale the server down before anyone can reach it.
- **Retention:** v1 keeps the audit rows forever; only their IP address and user agent are erased
  after the configured period (see [IP and user agent](#ip-and-user-agent)). Nothing in the app can
  delete rows. Pruning would be a migration-owner operation, documented with it, and the chain
  would then be verified from an anchored `(seq, prev_hash)`
  (`verifyAuditChain({ fromSeq, expectedPrevHash })`).
