# KOBE-850: AO-1: console homes show what needs attention

- **Status:** merged (PR #751); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-152-admin-overview-attention` in `../Kobe-g152`
- **Depends on:** none. KOBE-851 (sessions) and KOBE-852 (health tiles) add sections beside it.

## Plan

- Server: `services/server/src/admin-attention/` (queue definitions, counts, 15 s cache, last
  team reconcile result) and `routes/admin-attention.ts`, mounted at `/v1/team/attention`
  and `/v1/site/attention` (deviation from the ticket text, which says `/v1/admin/{team,site}/attention`: the coordinator chose the existing `/v1/team/*` and `/v1/site/*` convention, 2026-11-28).
- Web: `components/admin/attention.tsx` (`ConsoleAttention`), rendered by one line at the top of
  `ConsoleOverview` (two-line diff in `overview.tsx`, for KOBE-851's merge).

## Decisions

- Response `{queues: [{kind, category, count, oldestAt, href}]}`; `category` is `approval` (card
  link "Review") or `attention` (link "Open"). Permitted empty queues come back with count 0 (the
  page hides them); queues the caller may not act on are left out; no queue at all is a 403.
- Workspace: permissions from `teamPermissionsFor(role, {memorySteward})`, so a Workspace memory
  steward who is a plain member sees only Memory proposals. Site: role plus site grants (Skill
  reviewer: Registry only; Site memory steward: Site proposals only).
- Team counts run in one `withTeam()` transaction and name `team_id`. Site-scope egress requests
  (a team table) are summed with `scanTeams()`; every other Site count is a site table. No new
  code sets the team setting.
- Failed team reconcile: the reconcile summary was only logged on the replica that ran it. It is
  now also stored (counts and time, no namespace names) in `site_settings`
  `sandbox.team_reconcile.last`, so any replica can answer. No migration.
- Cache: 15 s per caller and permission set, in process; failures not cached; the site egress
  scan is shared across callers for 60 s.
- Filters: the review pages take no URL filter except Memory. Team Memory now opens on
  `?tab=proposals` / `?tab=site`, Site Memory on `?tab=proposals`; Agents takes `?tab=team|site`.
  The other pages open on their pending view by default (skill review `pending`, Registry `open`,
  site egress `pending`).
- Workspace deletion requests (KOBE-788..799): reserved slot in `SITE_ATTENTION_KINDS` and
  `SITE_QUEUES` (comments) and a label already in the web's map (`workspace_deletion_requests`).
- No audit event: the endpoints only read counts.
- Docs: `docs/guide/admin/team-admin.md` ("Needs your attention" under Open the Team console) and
  `site-admin.md` (new section); labels match the cards. No "For agents" change: the endpoints are
  not exposed through Kaiju MCP or the sandbox.

## Review round 1 (review-g152.md @ 229c034f1)

- M1 fixed: Site counts leave out what the caller cannot approve: their own break-glass, portable
  break-glass and legal hold (and release) requests and Registry submissions unless they are the
  only active site admin (the approve paths' rule), requests about themselves, Registry versions
  claimed by another reviewer, Site proposals they made or confirmed (KOBE-666), lapsed
  break-glass requests (`request_expires_at`). Tests: requester 0 / second admin 1, sole admin
  counts own. Registry filter is not seeded in the db test (needs a full Registry fixture).
- M2 fixed: team counts each in a savepoint, site counts each caught; a failing queue returns
  `{count: null, error: true}` (logged), the card says "Couldn't load this count", endpoint 200.
- L1: Workspace "Connectors failing" has no link (`href: null`) and says site admins see and fix
  them. L2: reconcile card has no link (server log names namespaces); record keeps
  `firstFailedAt` and is ignored after 3 reconcile intervals. L3: site egress count shared across
  callers (60 s cache). L4: lapsed break-glass excluded; JSDoc order in team memory page fixed.
- Skipped: reusing `memory/quality/queues.ts` counts (different filters: KOBE-666 exclusions,
  steward visibility; not worth coupling); failed git conversions/syncs and failed notification
  emails as attention items (not in the ticket; candidates for KOBE-852 health tiles); non-zero
  seeds for promotions, schedules, connectors, template drift (SQL runs at 0; filters mirror the
  pages).

## CI fix (PR #751, Gate 4 restore shard)

- Cause: `recordTeamReconcile` wrote `site_settings` `sandbox.team_reconcile.last` after every
  reconcile, including the start-up one on a fresh install, so `kaiju restore` refused the target.
- Fix: a healthy reconcile writes nothing (and deletes the row once failures heal); the key is
  listed in `JOB_SETTING_KEYS` (`packages/db/src/startup-seeds.ts`), the existing contract for
  background-job bookkeeping, so an install restored while a namespace fails is still accepted.
  The check is otherwise unchanged. Tests: db (healthy writes nothing, failing writes, healed
  deletes), unit (key listed).

## Inventory of pending/awaiting states (ac-2)

| State (table)                                                    | Home         | Why                                                                       |
| ---------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------- |
| `team_skill_reviews.status = pending`                            | Workspace    | Team admins review (`team.skills.review`)                                 |
| `skill_promotion_requests.state = pending`                       | Workspace    | Team admins confirm a Builder's Promote to Site                           |
| `memory_proposals.state = pending` (unexpired)                   | Workspace    | Curators (Team admins, Workspace stewards)                                |
| `site_memory_proposals.state = awaiting_team`                    | Workspace    | Team admins confirm for the Site                                          |
| `site_memory_proposals.state = awaiting_site`                    | Site         | Site admins and Site memory stewards decide                               |
| `site_memory_proposals.state = changes_requested`                | neither      | Unused state (see `rows.ts` OPEN_STATES)                                  |
| `egress_requests.status = pending`, `scope = team`               | Workspace    | Team admins decide (in the ceiling)                                       |
| `egress_requests.status = pending`, `scope = site`               | Site         | Site admins decide (outside the ceiling / internal, KOBE-602)             |
| `team_agent_roster.state = proposed`                             | Workspace    | Team admins (`team.agents.manage`)                                        |
| `site_agent_roster.state = proposed`                             | Site         | Site admins                                                               |
| `registry_versions.state IN (submitted, in_review)`              | Site         | Skill reviewers and Site admins                                           |
| `registry_versions.state = changes_requested`                    | neither      | Waits on the submitter, not a reviewer                                    |
| `break_glass_grants.status = pending`                            | Site         | A second Site admin approves (D10)                                        |
| `site_break_glass_grants.status = pending`                       | Site         | Same, for portable memories                                               |
| `legal_holds` / `site_legal_holds` pending or release requested  | Site         | A second Site admin approves (D18)                                        |
| `connector_ui_resources.status = drifted`                        | Site         | Site admin approves changed MCP App templates (D27)                       |
| `approvals.status = pending` (tool calls)                        | neither      | The run's member decides in the conversation                              |
| `agent_transfers.state = pending`                                | neither      | The receiving person accepts                                              |
| `memory_project_suggestions.state = pending`                     | neither      | Project editors/owners decide in To review; per project, not an admin job |
| `memory_candidates.state = open`                                 | neither      | Each thread author's own To review                                        |
| invitations (pending acceptance)                                 | neither      | Waits on the invitee                                                      |
| project commits awaiting approval                                | neither      | No such state exists: readers cannot commit; no approval queue            |
| workspace deletion requests                                      | Site (later) | Not built (KOBE-788..799); slot left                                      |
| notification/email outboxes, budget reservations, eval/scan jobs | neither      | Internal job states, no decision                                          |

Beyond approvals (ac-4): connectors whose last probe failed (`connectors.refresh_skipped`,
Workspace: the team's enabled ones; Site: all), budgets past 80 % in the current period
(`budget_alerts`; Workspace: team and member budgets; Site: the site budget), schedules paused by
the system (`paused_by IN (deactivation, agent_unavailable)`), failed team reconcile (Site). OAuth
token expiry is left out: access tokens are per member and refreshed automatically (KOBE-110);
members see their own connection problems in My connectors.

## Open questions (for Chris or the coordinator)

- Settled by the coordinator 2026-11-28: the browser spec checks the Site home's Registry card
  against the Registry queue (a submission needs a full eval scorecard); endpoints follow the
  `/v1/team/*`, `/v1/site/*` convention instead of the ticket's `/v1/admin/...`.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/admin-attention/admin-attention.db.test.ts` (member 403, steward
  sees only memory proposals, Marketing's admin counts none of Finance's rows, site 403 for team
  admins, Skill reviewer sees only the Registry); unit tests `admin-attention.test.ts`.
- ac-2: table above.
- ac-3, ac-4: `apps/web/components/admin/attention.test.tsx` (cards, age, Review/Open links, All
  clear, 60 s and focus refresh, hidden for members, unknown kinds); `memory-consoles.test.tsx`
  (`?tab=`).
- ac-5: the tests above plus `e2e/browser/tests/admin-attention.spec.ts` (coordinator runs it on
  gate1 after deploy).
- ac-6: guide pages above.
