# KOBE-894: Smart Starters SS-B: generation job

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-894-smart-starters-job` in `../Kaiju-wt894`, PR #821 (on main
  after SS-A, PR #818, merged).
- **Depends on:** KOBE-893 (tables, settings). SS-C (KOBE-895) serves the rows, SS-D (KOBE-896)
  adds **Refresh now** (calls `deps.smartStarters.refresh(teamId, { trigger: "on_demand",
requestedBy })`), the controls and the guide.

## Plan

`services/server/src/smart-starters/`: `gather.ts` (reads), `topics.ts` (clustering),
`prompt.ts` (call and reply), `privacy.ts` (screen), `store.ts` (writes), `refresh.ts` (one
Workspace), `job.ts` (nightly). New server-call purpose and usage kind `smart_starters`.

## Decisions

- **Topics come from conversation titles**, not raw transcripts: the title is the summary Kaiju
  already keeps of each conversation (the auto-title, or the owner's own). v1.3 semantic memory
  embeds memory statements (facts and preferences), not what a conversation asked, so there is no
  per-conversation summary or embedding to reuse; embedding every title would cost a model call
  per conversation. Clustering is lexical (content terms, inflection and spelling folded; join on
  > = 2 shared terms and >= 60 % of the shorter title), deterministic and free.
- **Counted conversations** (`gather.ts`): owner is a current, active member who has not opted
  out; not in Trash/purged; not a builder test, Workbench test or eval thread; not created by a
  schedule; not a fork or copy (its title is another conversation's wording, and would let one
  asker count as two members); at least one `user` message run; created in the last 30 days;
  newest 2 000 at most. Distinct members = distinct owners.
- **Per-run cap**: at most 8 topics, 5 titles each (one per member first), 120 characters each,
  in one call; output capped by the purpose (1 024 tokens, 3 072 for reasoning models), 60 s.
  No topic: no call. Purpose limits in `@kaiju/protocol` `SERVER_CALL_LIMITS.smart_starters`.
- **Model and budget** (SSD2): purpose `smart_starters`, run-less like `skill_manifest` (token
  names no thread or run; usage row `kind = smart_starters`, no sandbox, no run: migration 0276
  widens `run_usage_kind`/`_shape`, NOT VALID as before). Model: the Workspace default
  (`resolveRunModel` without an alias; there is no separate "small model" setting, titles and
  follow-ups use the thread's model, which defaults to it; security review LOW: same model as
  titles/follow-ups already). **Billed to the Workspace alone** (review HIGH): new
  `serverCallWorkspaceBilled` purposes (`@kaiju/protocol`); the gateway's budget gate judges and
  reserves only the Site and Workspace lines for them (member lines filtered in `linesFor`), and
  the spend trigger `kobe_count_model_spend` (migration 0276) books `smart_starters` rows on the
  Workspace's own `model_spend_daily` row (`user_id` = nil UUID, `WORKSPACE_SPEND_USER_ID`), which
  team lines sum and no member line reads (the default member budget skips it). The token still
  names an active member as **carrier** only (virtual key, liveness, usage row's user FK): the
  admin who asked, else the earliest active Workspace admin. The server skips the call at 80 % of
  a Site or Workspace line (`loadTeamBudgetLines`, member lines ignored); the gateway again.
  Remaining member touch: the carrier's per-minute request count takes the one call.
- **Privacy screen** (`privacy.ts`, rule 2): every label and prompt is refused (dropped, counted
  `dropped`) on a digit, link or domain, `@`, identifier shape (`_`, `/`, camelCase, dotted
  names, code marks, brackets), quotation marks, a word of any member's name or e-mail local part,
  a proper noun from a source title, any capitalised word inside a sentence (generic acronyms
  allowed), a run of 4 words shared with any source title, or a whole 3-word title; and (review
  MEDIUM) look-alike text (changed by NFKC, invisible/format characters, letters of two scripts)
  and any content word present in source titles of fewer than 3 distinct members (a lower-case
  customer, a first-word name, a project code). The prompt
  also tells the model all this, and the titles travel between per-call nonce markers as data.
- **Writes** (`store.ts`): one transaction, only if the switch is still on. A new starter that
  matches an existing generated row (same label, or >= 2 and >= 60 % shared terms) updates it:
  count and `generated_at` move on, `hidden_at` stays, a pinned row keeps its wording. Unmatched
  generated rows are deleted unless hidden or pinned (retention removes those after 30 days not
  produced). Admin starters untouched. Resources replaced outright.
- **Resources** (SS3, SSD9): projects (conversation's project), project files (thread-file map,
  not deleted, path valid for the table's CHECK), connectors and connector tools (`tool.result`
  events named `mcp__<segment>__<tool>`, mapped to the Workspace's enabled connectors by Pi
  segment); each only when >= 3 distinct counted members used it; `use_count` = distinct
  conversations; top 100. Personal workspace files never count (not shareable). Built-in tools
  have no resource kind. Run events a compaction removed no longer count.
- **Failures** write nothing (previous starters stay): switch off/Site forbids (`inactive`), no
  server calls configured (`unavailable`), another refresh leased (`busy`), no carrier, no model,
  budget, call failed, unreadable
  reply. Logged with codes and counts only. A reply whose starters all fail the screen is a
  success with zero starters (privacy wins).
- **Lease** (review LOW): a refresh claims the Workspace under the `teams` row lock and refuses
  (`busy`) while another started less than 5 minutes ago, on any replica, so on-demand and
  nightly refreshes cannot double-spend.
- **Scheduling** (SSD1): `SmartStartersJob` in `startup/jobs.ts`, hourly check on every replica,
  session advisory lock `kaiju.smart-starters` (one replica per pass). Due = switch on, Site
  allows, and `teams.settings.smart_starters_run_at` missing or >= 20 h old; the marker is set
  when a refresh starts (failed or not), so a failing Workspace retries the next day, not hourly.
  Listing via `scanTeams()` (working states), each refresh in its own `withTeam()` transactions.
- **Audit:** `team.smart_starters_refreshed` (`trigger`, `topics`, `starters`, `dropped`,
  `hidden`, `removed`, `resources`), system actor nightly; only on a successful write.

## Guide (docs/guide)

No guide page in SS-B: nothing a member, admin or in-sandbox agent sees or can do changes yet.
The job only fills tables no screen reads (SS-C serves the chips) and has no control in the app
(SS-D adds Refresh now, hide, pin, the switch and the guide pages together). Usage dashboards
group by `kind`, so the new `smart_starters` kind shows there as its id until SS-D names it;
`docs/design/server-model-calls.md` and `docs/audit-log.md` are updated.

## Open questions (for Chris or the coordinator)

- Carrier: a Workspace-scoped virtual key in the gateway would drop the member carrier entirely
  (bigger change: gateway sync, principals, usage FK); not done.
- **Must for SS-D:** the guide page where admins turn Smart Starters on must say that a refresh
  sends a few conversation titles verbatim to the Workspace's model provider (spec §4 rule 7).
- Topics from titles only: untitled conversations do not count.

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/smart-starters/refresh.db.test.ts` "rewords only topics three
  distinct counted members asked about" (opted-out, Trash, fork, schedule, out-of-window
  excluded; model input checked), "makes no call..."; `topics.test.ts`.
- ac-2: `refresh.db.test.ts` "drops every starter that copies member wording..." (seeded names,
  customer, numbers, verbatim titles; stored text checked for 4-word overlaps); `privacy.test.ts`.
- ac-3: `refresh.db.test.ts` "counts projects, project files and connector tools...".
- ac-4: `refresh.db.test.ts` failures (call failed, unreadable, no client), budget at 80 %,
  hide/pin/admin rows kept, inactive; `packages/db/src/usage.db.test.ts` (usage kind),
  gateway `server-call.test.ts`, protocol `server-call.test.ts`.
- ac-5: Opus security review: coordinator.
