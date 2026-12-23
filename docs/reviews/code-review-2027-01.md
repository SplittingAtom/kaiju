# Code review, January 2027 (KOBE-1049 parts 1 and 4)

Part 1 is a comprehensive code review. Part 4 lists areas for improvement. Part 2 (dead code and
unused libraries) and part 3 (benchmarks) run in their own lanes, so this report removes no code
and measures nothing.

- **Base:** `origin/main` at `8f80264dc` (2026-12-23).
- **Builds on:** the 2026-10-23 improvements review
  (`docs/review-2026-10-23-improvements-and-semantic-memory.md`), the 2026-11-20 security,
  storage and code review with its second pass (coordinator notes, items P2-1..P2-48 and the
  security and storage series), `docs/reviews/component-usage-2026-12.md` (KOBE-1048) and
  `docs/reviews/dependency-evaluation-2027-01.md` (KOBE-1050). Items already reported there are not
  repeated here.
- **Scope:** code changed since 2026-11-21 in every workspace, plus a full pass over the
  server-side request forgery (SSRF) guards, the approval HMAC, the sandbox frame gate and route
  authorization.

## Summary

| Severity | Found |         Fixed in this PR |
| -------- | ----: | -----------------------: |
| CRITICAL |     0 |                        — |
| HIGH     |     1 |                        1 |
| MEDIUM   |     1 |         — (ticket, CR-2) |
| LOW      |    11 | — (tickets, CR-3..CR-13) |

A known CI flake (file-share refusal audits) is also fixed in this PR, and so is a second test with
the same race.

New code since the last review keeps the hard boundaries well. I found:

- no authorization gap on any route checked;
- no new team table missing RLS;
- no sandbox frame that takes its identity from the frame itself;
- no SSRF route through the three proxies or the server's own outbound calls.

The one HIGH is a correctness bug: Workspace deletion halts when two or more break-glass grants on
the Workspace are still active.

## Method

- **Areas:** four read-only sweeps, verified by hand:
  - route authorization against middleware, the store queries and the OpenAPI catalog notes;
  - tenancy, RLS and migrations 0238..0323;
  - the sandbox wire, approvals and sandbox-agent;
  - the proxies, model-gateway, web XSS and the chart.
- **Verification:** each finding below was confirmed by reading the code path. The HIGH was also
  reproduced by a failing database test before the fix.
- **File and function sizes:** `wc -l` over tracked non-test sources, and a TypeScript-AST pass that
  measures each function body's line span.
- **Duplication:** a grep for helpers defined under the same name in three or more files.

## Part 1: findings

### HIGH

#### CR-1 Workspace deletion halts with two or more active break-glass grants (fixed)

- **Evidence:**
  - `services/server/src/workspace-deletion/settlement.ts:211-230`: the access batch revokes every
    open grant inside one `d.db.transaction` (`:318`) and calls `enqueueNotifications(tx, row,
"revoked", { wasActive })` for each one.
  - For an approved grant this reaches `activeTeamAdmins` (`break-glass/outbox.ts:50`), which runs
    `withTeam(tx, …)`.
  - `packages/db/src/with-team.ts:32` throws `nested withTeam is not allowed` once a team is set.
    The team setting survives the released savepoint.
- **Effect:**
  - The second active grant throws, and the batch fails on every retry.
  - After 10 failures the deletion halts `failed` in phase `access` (reproduced; see the test
    below).
  - The Workspace stays `deleting` until someone intervenes by hand.
  - Nothing prevents two active grants on one Workspace: two Site admins, or one grant scoped to a
    member and one to the whole Workspace.
- **Fix (this PR):**
  - The batch reads the team admins once, only when an approved grant is among those it revokes,
    and passes them to the outbox (`enqueueNotifications(..., { teamAdmins })`).
  - The single-grant path is unchanged.
  - New test: `settlement-verify.db.test.ts` "revokes several active break-glass grants in one
    settlement batch". It fails without the fix and passes with it.
- **Release note:** `docs/release-notes/2026-12-23-0749-deletion-several-break-glass.yaml` (admin).

### MEDIUM

#### CR-2 Nothing limits QuickSetup to its allowed tables while it runs

- **Evidence:**
  - `packages/db/src/quick-setup.ts:118-121` sets the team through `set_config(...)`, which grants
    full RLS reach over every team table for the visit.
  - The guard `packages/db/src/quick-setup-callers.test.ts:28-33,53-57` matches only raw SQL
    (`FROM|JOIN|INTO|UPDATE|TABLE <name>`) in files under `skills/quick-setup/`.
  - Its allowed list has 4 tables. CLAUDE.md allows 9 (including `team_members` read-only and the
    `member_skill_enablements`, `team_skill_requests`, `team_skill_optouts` and
    `team_skill_blocks` tables).
- **Gaps:**
  - The guard does not see Drizzle table objects (`.from(teamMembers)`).
  - It does not follow helpers the module imports from other modules: `setTeamSkillAccessIn`
    (`../access.js`), `catalogSkillInstallIn` and `uninstallCatalogSkillIn`
    (`../team-installs.js`), `decideReviewIn` (`../review.js`) and `deprecateSkillIn`
    (`../registry/retire.js`).
  - The statement-log test (`quick-setup-tables.db.test.ts`) covers only the paths its scenarios
    run.
- **What is sound:** the Setup-mode refusal, the refusal when a team is already set, and the
  active-Workspace filter.
- **Suggested fix:** run the visit under `SET LOCAL ROLE kaiju_quick_setup`, a role granted only
  the allowed tables, so the database enforces the list. At least make the static guard catch
  Drizzle table identifiers and walk imported helpers, and bring its list in line with CLAUDE.md.
- **Effort:** M. Needs a role in the tenancy registry and an owner decision, so it is not fixed
  here.

### LOW

| #     | Finding                                                                                                                                                                                                                                                                                               | Evidence                                                                                                                                                                                                                                                                                   | Suggested fix                                                                                                                                          |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CR-3  | `repo.status` is the one sandbox frame with no lease check: a sandbox can name any earlier run of the same member and overwrite that member's `git_working_copies` row (branch, ahead/behind, dirty). Impact stays inside the member's own data, because the sandbox controls what it reports anyway. | `sandbox-wire/connection.ts:495-496`; `sandbox-wire/frames/repo-status.ts:25-36` (capability and rate only); `git/working-copy.ts:99-105` (no run-state check)                                                                                                                             | Call `checks.run(run_id, thread_id, "repo.status")` before `take()`; add `r.status IN ('running','waiting_approval')` to the query                     |
| CR-4  | A used single-use allowance can be granted again after 4096 later checks evict it. It still needs a fresh policy decision (any approval prompt appears again), but the "repeat is replayed" promise weakens and audit rows keyed on `tool_call_id` doubles                                            | `artifacts/allowed.ts:80-86` (`ALLOWED_MAX = 4096`, oldest evicted); duplicate detection by `request_id` in `sandbox-wire/frames/policy.ts:51-52`                                                                                                                                          | Keep a per-run set of answered `tool_call_id`s that outlives eviction, or refuse a `policy.check` whose `tool_call_id` was already answered in the run |
| CR-5  | The Site Memory Workbench skips the Workspace-state check when `workspace_id` is given: a Site curator who is a member can preview a Workspace that is `deleting` (or otherwise not active)                                                                                                           | `routes/memory-workbench.ts:135-141` (returns `body.workspace_id` without `requireTeam`); `memory/preview/guard.ts:119-138` (membership only)                                                                                                                                              | Have `assertMayPreview` join `teams` and apply `workspaceAllows`, or have `siteWorkspace` return `workspaceNotActiveBody`                              |
| CR-6  | Site-wide tables hold team references that the catalog check does not see, so they are missing from `deletion-plan.ts` and keep pointing at deleted Workspaces                                                                                                                                        | `drizzle/0319_agent_version_checks.sql:8,36` (`eval_team_id`), `0312_agent_draft_revisions.sql:128` (`site_agents.builder_team_id`), `0307_connector_skill_syncs.sql:12` (`after_team_id`); `catalog.db.test.ts:200-213` matches only a column named `team_id` or a foreign key to `teams` | Flag every uuid column ending in `team_id`; register or clear these in the deletion plan                                                               |
| CR-7  | `agent_suggestion_state` holds one row per member in a site-wide table with no RLS (timestamps only)                                                                                                                                                                                                  | `drizzle/0318_agent_suggestion_state.sql`; `tenancy/agents.ts:99,163` (`siteWide`)                                                                                                                                                                                                         | Make it a user table under `withUser()`, or record it as an accepted exception                                                                         |
| CR-8  | `scanTeams()` and the break-glass `workspacesOf` refuse an existing team setting but not an existing user scope; `withTeam` and `withQuickSetupTeam` refuse both                                                                                                                                      | `packages/db/src/team-scan.ts:33-39`; `break-glass/portable-read.ts:289-294`                                                                                                                                                                                                               | Also refuse when `USER_ID_SETTING` is set                                                                                                              |
| CR-9  | CLAUDE.md says `scanTeams()` visits "every team in its own transaction"; the code uses one transaction for all teams                                                                                                                                                                                  | `packages/db/src/team-scan.ts:33` (`db.transaction` around the loop)                                                                                                                                                                                                                       | Correct the CLAUDE.md wording, or split the loop if per-team isolation was the intent                                                                  |
| CR-10 | The mcp-proxy and the server's connector URL check resolve names with the system resolver, so pod search domains apply (`https://kaiju-postgres-rw` resolves in-cluster). Every address is still checked by the address policy, so this only reveals which names exist through different error codes  | `mcp-proxy/src/upstream.ts:73-78`; `server/src/connectors/url-policy.ts:44-47`; compare `egress-proxy/src/resolver.ts:18` (trailing dot)                                                                                                                                                   | Reuse the egress proxy's resolver (FQDN with a trailing dot, no hosts file)                                                                            |
| CR-11 | The web's inline-logo blocklist can be stepped around with a single-quoted `href='…'` or an entity-encoded `&#106;avascript:`. This is defence in depth only: the server rebuilds the SVG from an allowlist, and only a Site admin uploads logos                                                      | `apps/web/lib/theme/inline-logo.ts:19-20`                                                                                                                                                                                                                                                  | Add `'` to the quote class; refuse `&#` anywhere in the markup                                                                                         |
| CR-12 | A crafted memory list cursor gives 500 instead of 400: the id regex `[0-9a-f-]{36}` accepts non-UUIDs before a `::uuid` cast, and `\d{1,20}` overflows `::bigint` (the same class as P2-16, which was fixed for SCIM)                                                                                 | `memory/items/read.ts:28`, `memory/proposals/page-cursor.ts:17`, `skills/site-edit/site-publish.ts:182`                                                                                                                                                                                    | Use `z.uuid()` and `\d{1,18}` (or a range check)                                                                                                       |
| CR-13 | Failures to set the shared-folder mode are swallowed: a project checkout can stay writable or owned after `setMode` fails, with no log. The server still decides commits, so a member cannot commit without the right role                                                                            | `sandbox-agent/src/workspace/checkouts.ts:64-89` (`.catch(() => {})`)                                                                                                                                                                                                                      | Log at warn with the path; count the failures in the agent's status                                                                                    |

### Checked and found fine (no new finding)

- **Route authorization:**
  - **Covered:** site connectors and connector skills (including the opt-out summary read), QuickSetup, member credentials and OAuth, Workspace
    deletion, Workspace git, audit viewer and export (CSV formula escaping), model prices,
    agent builder, drafts and scenarios, memory notes, history and Workbench, smart and context
    starters, and skill builder drafts.
  - **Results:**
    - `requireTeam` resolves the team from membership, never from the header alone.
    - Id lookups run inside `withTeam` and filter on `team_id`.
    - Private rows filter on the owner.
    - Every permission the catalog notes name matches the middleware.
- **Tenancy:**
  - Every new team table in migrations 0238..0323 has `team_id NOT NULL`, ENABLE and FORCE RLS,
    and the canonical policy with WITH CHECK.
  - There is no `SECURITY DEFINER` and no `USING (true)`.
  - Every function pins `search_path`.
  - Grants come only from the registry.
  - The opt-out summary is written only inside `withTeam` and read only behind
    `site.connectors.manage`.
  - Every `withUser()` caller passes the session's, run owner's or verified principal's id.
- **Sandbox boundary:**
  - **Approval HMAC:** canonical JSON over a fixed tuple, a constant-time compare with a length
    check, expiry checked before the MAC, single use through the store.
  - **Gated frames:** capability, then lease, then an allowance bound to
    `(run, tool_call_id, tool, sha256(canonical input))`.
  - **Identity:** team and user always come from the verified connection.
  - **Limits:** 4 MiB frame cap.
  - **Paths:** checked lexically and physically, with `O_NOFOLLOW`.
  - **Pi:** its environment is built from an allowlist.
- **SSRF:**
  - The shared address policy covers RFC 1918, loopback, link-local, metadata, CGNAT,
    IPv4-mapped and embedded IPv6, ULA and multicast.
  - The egress proxy connects to the address it checked (no rebinding window).
  - The MCP proxy uses `redirect: "error"` and a pinned lookup.
  - Server OAuth and SSO fetches pin the lookup and refuse redirects.
  - The model-gateway forwards only to Bifrost, with headers allowlisted.
- **Web:**
  - Markdown has no raw HTML, and URLs allow only http, https and mailto.
  - The only `dangerouslySetInnerHTML` is the server-rebuilt logo.
  - No `srcdoc`, and frames are never `allow-same-origin` with `allow-scripts`.
  - Message handlers check both the event source and the origin.
  - `safeReturnTo` refuses `//`, `/\` and encoded slashes.
- **Chart:**
  - Every workload is non-root with RuntimeDefault seccomp, a read-only root filesystem and ALL
    capabilities dropped.
  - Egress `0.0.0.0/0` always excludes private ranges and 169.254/16, and there is no IPv6 egress.
  - No Secret get or list and no pod exec in RBAC.

### Sizes

Since the 2026-11-20 inventory, the number of non-test source files over 800 lines fell from 16 to 12. Two of the twelve are OpenAPI catalog data and one is audit event data:

| Lines | File                                                             | Note                                        |
| ----: | ---------------------------------------------------------------- | ------------------------------------------- |
|  1018 | `services/server/src/openapi/catalog/details/skills.ts`          | catalog data; split per sub-area            |
|  1006 | `services/server/src/openapi/catalog/details/projects-agents.ts` | catalog data                                |
|   991 | `services/server/src/git/repo-commit/commit.ts`                  | logic; split plan, write and push steps     |
|   986 | `services/server/src/deps.ts`                                    | `createServerDeps` is one 632-line function |
|   968 | `apps/web/lib/shell/commands.ts`                                 | one command array                           |
|   922 | `services/sandbox-agent/src/agent.ts`                            | was 1086                                    |
|   895 | `services/server/src/sandbox-wire/policy-check.ts`               | `decidePolicyCheck` (P2-26)                 |
|   860 | `services/server/src/openapi/catalog/details/site-people.ts`     | catalog data                                |
|   842 | `services/server/src/startup/jobs.ts`                            | job wiring                                  |
|   836 | `packages/db/src/audit/events/skills.ts`                         | audit event data                            |
|   833 | `services/server/src/sandbox-wire/connection.ts`                 | was 1837                                    |
|   806 | `services/server/src/retention/job.ts`                           |                                             |

The longest functions are below. Factories and route mounters, whose length is mostly wiring, are
grouped separately.

- **Logic:**
  - `mcp-proxy/src/mcp.ts:487` `decideAndForward` (269 lines)
  - `sandbox-agent/src/threads/spawn.ts:76` `spawnPi` (240)
  - `egress-proxy/src/git/relay.ts:65` `relayGit` (227)
  - `server/src/pg-listen.ts:169` `createListenClient` (316)
- **UI:**
  - `apps/web/.../agent-builder-page.tsx:175` `Builder` (436)
  - `apps/web/components/chat/chat-workspace.tsx:119` `ChatWorkspace` (350)
  - `apps/web/components/admin/team/git/connect-panel.tsx:101` `ConnectSteps` (325)
- **Factories:**
  - `server/src/deps.ts:354` `createServerDeps` (632)
  - `git-hosts/github/adapter.ts:122` `createGitHubAdapter` (557)
  - `agents/version-routes.ts:182` `mountVersionRoutes` (484)
  - `sandbox-lifecycle/lifecycle.ts:169` (466)
  - `sandbox-wire/wire.ts:177` (455)

### Duplicated logic

- **`roundUsd`:** seven copies with two different precisions. Four round to 1e-6:
  `packages/protocol/src/skill-evals/compute.ts:61`, `server/src/admin-summary/trends.ts:142`,
  `skills/evals/execution.ts:31` and `skills/trigger-test/tester.ts:83`. Three round to 1e-4:
  `agents/eval/estimate.ts:64`, `agents/scenarios/start.ts:151` and `skills/evals/estimate.ts:117`.
  Estimates and actuals are rounded differently, so an estimate shown next to an actual can
  differ in the fifth decimal place.
- **Cursor codecs:** eight hand-written `decodeCursor` functions, some returning null and some
  throwing, although `makeCursorCodec` already exists (`memory/items/read.ts:26`).
- **Small helpers:** `isRecord` is defined 24 times (14 of them in sandbox-agent) and `sha256Hex`
  11 times. `packages/protocol` would be the shared home.

## Part 4: areas for improvement

The table is ranked by value for effort. Effort is S (under a day), M (one to three days) or
L (a week or more).

| Rank | Area              | Improvement                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Effort |
| ---: | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
|    1 | DX, flaky tests   | 37 database test files still wait on a fixed `setTimeout(r, ≥100 ms)`, 138 such sleeps across all tests. 42 commits since 2026-11-01 mention flakes, and most were this race (an audit or background write read too early). Replace the sleeps with `deps.background.idle()` or a poll helper `eventually(query, predicate)` in `testing/`, and add a lint rule against `setTimeout(r, N)` in `*.db.test.ts`. Hot spots: `workspace-sync-limits` (5), `connector-refresh` (5), `break-glass` (4), `audit-pii` and `audit-export`.                                                                                      | M      |
|    2 | Tenancy guards    | Enforce in the database what the guard tests check by pattern today: a dedicated role for QuickSetup (CR-2), and later for `scanTeams()` visits. A pattern guard cannot follow helpers.                                                                                                                                                                                                                                                                                                                                                                                                                                | M      |
|    3 | Correctness tests | Several multi-row batch paths are tested with one row only (CR-1 was one). Add "two of each" cases to the deletion settlement, the break-glass expiry sweep and the connector skill sync.                                                                                                                                                                                                                                                                                                                                                                                                                              | S      |
|    4 | Observability     | The server exports HTTP, run, model, MCP, approval, sandbox and job metrics. It has none for background-task failures (`BackgroundTasks` errors are only logged), for LISTEN/NOTIFY lag or fan-out, for sandbox-wire connections and frame refusals, or for workspace-sync bytes and failures. A deletion halted in `failed` shows only "unexpected error (Error)" in its progress record; the log carries the stack. Add a `kaiju_background_failures_total{component}` counter and a `kaiju_sandbox_wire_refusals_total{reason}` counter, and record the error class and first line in the deletion progress record. | S–M    |
|    5 | Consistency       | One money-rounding helper in `@kaiju/protocol` (see Duplicated logic), and one cursor codec used everywhere (`makeCursorCodec`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | S      |
|    6 | Architecture      | Split `createServerDeps` (632 lines) into per-area builders (`deps/<area>.ts`), as KOBE-815 did for audit and OpenAPI: it is the file most branches touch.                                                                                                                                                                                                                                                                                                                                                                                                                                                             | M      |
|    7 | Architecture      | `git/repo-commit/commit.ts` (991 lines) is new since the last review and already near the size the old `connection.ts` had before its split. Split the plan, write and push steps now, while the code is fresh.                                                                                                                                                                                                                                                                                                                                                                                                        | M      |
|    8 | DX                | The OpenAPI catalog detail files (1000+ lines each) are data. Split them per sub-area so two branches adding routes stop meeting in one file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | S      |
|    9 | Docs              | CLAUDE.md drifts from the code (CR-9 `scanTeams` transaction wording; the QuickSetup guard lists 4 of the 9 allowed tables). Have the guard tests read their allowed lists from one place that CLAUDE.md links to, or add a test that the two agree.                                                                                                                                                                                                                                                                                                                                                                   | S      |

## Proposed tickets (not filed)

- **CR-2** QuickSetup: enforce its allowed tables in the database (dedicated role), and fix the
  guard's table list and blind spots.
- **CR-3** `repo.status`: require the run to be leased on this connection and active.
- **CR-4** Single-use allowances: refuse a `tool_call_id` already answered in the run, even after
  eviction.
- **CR-5** Site Memory Workbench: refuse a Workspace that is not active.
- **CR-6** Catalog check: flag every `*team_id` uuid column; register `eval_team_id`,
  `builder_team_id` and `after_team_id` in the deletion plan.
- **CR-7** `agent_suggestion_state`: user table under `withUser()`, or a recorded exception.
- **CR-8** `scanTeams()` and `workspacesOf`: also refuse inside a user scope.
- **CR-9** CLAUDE.md: correct the `scanTeams()` transaction wording.
- **CR-10** mcp-proxy and connector URL check: resolve as an FQDN, without search domains.
- **CR-11** Inline logo check: catch single quotes and character entities.
- **CR-12** Memory cursors: strict UUID and bigint range (400, not 500).
- **CR-13** sandbox-agent checkouts: log folder-mode failures.
- **I-1** Tests: replace fixed sleeps in database tests with a wait helper, plus a lint rule.
- **I-1b** Flake: `startup/workspace-state-jobs.db.test.ts` "write nothing to a Workspace that is
  not active" failed once in a full server DB run (2026-12-23; passed alone twice). The run-ending
  writes `approvals` is allowed in `pending_deletion` (runs, run_events, thread_entries, threads,
  thread_app_results, run_tokens) were pinned on the next three jobs (`elicitations`, `budgets`,
  `egress-requests`), so something lands after `approvals.once()` and `background.idle()`
  resolve. `sweepExpired` and `expireByTtl` are awaited, so the late writer is still to be found
  (candidates: a timer started by the harness, such as the orchestrator's sweep). Find it and wait
  for it, or let the snapshot settle before attributing changes.
- **I-3** Tests: two-row cases for settlement, expiry sweep and connector skill sync batches.
- **I-4** Metrics: background-task failures, sandbox-wire refusals, LISTEN lag; error detail in a
  halted deletion's progress record.
- **I-5** One `roundUsd` and one cursor codec.
- **I-6** Split `createServerDeps` per area.
- **I-7** Split `git/repo-commit/commit.ts`.
- **I-8** Split the OpenAPI catalog detail files.

## Questions for Chris

1. **CR-2:** may QuickSetup run under its own database role with grants on only the allowed
   tables? This adds a role to the tenancy registry and is a change in how an accepted exception
   is enforced. Recommended: yes.

(A halted `failed` deletion already resumes through Confirm in the Site console, KOBE-793, so no
retry button is proposed. After CR-1, a deletion halted by that bug resumes the same way.)
