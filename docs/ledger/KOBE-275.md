# KOBE-275: Answer feedback: thumbs up/down per answer, agent-owner quality totals, Langfuse scores

- **Status:** merged (PR #307); earlier: implemented on `group-2-quality` (not pushed), console page included; gate1 checks pending
- **Branch / worktree:** `group-2-quality` in `../Kobe-g2` (group branch with KOBE-274, no own PR)
- **Depends on:** KOBE-274 (run trace ids), KOBE-273 (gate1 Langfuse), KOBE-221 (team share)

## Plan

1. Contract `packages/protocol/src/feedback.ts` (body, rating, thread list, totals, error codes).
2. DB: `answer_feedback` (0108 generated), RLS / break-glass / hold guards (0109 custom), probe.
3. Server: rate / change / clear / list routes, owner totals, export, Langfuse score queue.
4. Web chat: thumbs, reason chips and comment on each answer. 5. Browser e2e spec. 6. Docs.

## Decisions

- **Readers rate (departs from Chris's default "owner only"):** the ticket's scope says "read-only
  threads (shared to a project) can be rated by the viewer for themselves"; the spec says nothing
  about feedback. So whoever can read the thread (`findThread`: owner, project readers, team-share
  readers) rates it, each for themselves. Nobody sees another member's rating, the thread owner
  included. Chris: say if you want owner-only after all (one check in `feedback/store.ts`).
- **One row per (run, member)**, `answer_feedback` keyed (team_id, id), unique (team_id, run_id,
  user_id); composite FKs to runs, threads and (MATCH SIMPLE) thread_entries, all ON DELETE CASCADE,
  so ratings go with the run/thread (Trash purge, retention, Delete forever) and team. Only ended
  `message` runs; Trash and builder test threads refused (`thread_in_trash`, `test_thread`).
- **Reasons and comment only on a thumbs down** (checked in zod and SQL). Reasons are a closed set
  (`wrong`, `ignored_instructions`, `unsafe`, `too_slow`, `other`); comment 1..500 chars, no control
  characters except newline/tab.
- **Agent snapshot** (scope, id, version, model alias) taken at the first rating from the run's
  `run.started` event; after D18 compaction (7 days) the thread's pin, model unknown (null).
  Changes keep it. No FK on it: totals survive an archived agent.
- **Clear works after losing access:** `DELETE` touches only the caller's own row, so a reader
  whose share ended can still take back their comment; always 204 (no oracle).
- **Legal hold, silent (review B1, S2):** a hold never refuses or shows itself. While a hold covers
  the thread's owner or the rater, a member's change or clear goes through and answers exactly as
  without one; a trigger copies the old row into `answer_feedback_history` (0110/0111: team policy,
  thread-bound break-glass read, immutable, delete/TRUNCATE refused while the owner is held,
  cascades with its thread). Copies are made only while the thread exists, so a rater's hold never
  stalls the purge of someone else's unheld thread (cascades see the thread gone). An unchanged
  retry keeps nothing. The 0109 refusing triggers are dropped in 0111. Once no hold covers owner or
  rater, the retention pass purges the kept rows (`retention/feedback-history.ts`, audited
  `retention.feedback_history_purged`, review R3). Tests: held and unheld owners and readers get the
  same responses; the old values are kept, then purged after the release (db and server).
- **Break-glass:** `break_glass_read` policy shaped like artifacts' (thread-bound). No break-glass
  read kind exposes ratings yet (none needed for v1; the policy keeps the rule "content readable
  only under a grant").
- **Not audited** per click (ticket); reading totals needs no break-glass (counts only).
- **Export:** `feedback.json` in the member's thread export lists their own ratings in the team
  (with comments), on their threads and on threads shared with them; never another member's.
- **Totals** (`GET /v1/agents/{id}/feedback?window=7|30|90`, Chris 2026-10-16: fixed windows only):
  the last 7, 30 (default) or 90 finished UTC days, ending at the start of today; any other query
  (custom `from`/`to`, `bucket`, repeated `window`) is a 400. Per version up/down/rate, reason
  counts, by model alias, and a daily series by `updated_at`. Every number stands on
  `FEEDBACK_MIN_RATERS` = 5 distinct raters other than the caller (S1); below it the totals show
  `enough: false`, and a breakdown (versions, a version's models or reasons, days) is null unless all
  its non-empty cells pass, so no hidden cell is the total minus the rest (R2). **Residual
  (accepted):** comparing nested windows, or the same window on different days, can still narrow
  raters down over time; exact counts can't fully prevent that (`docs/answer-feedback.md`). Who:
  team agent → whoever may edit it (builder-owner) or team admins; personal → its owner; gallery →
  team admins. The SQL selects no comment, thread, run, entry or user column (tests grep it).
- **Langfuse:** Langfuse's public scores API (OTLP has no scores) with the exporter's own endpoint and
  headers, on only when `KOBE_OTEL_ENDPOINT` ends in `/api/public/otel`. Score id = the rating's id
  (change → upsert, clear → delete), trace id = `runTraceId(run)`, `BOOLEAN` 1/0, metadata ids and
  reason codes (no rater id), comment only with `captureContent`. After commit, a bounded per-replica
  queue that re-reads the row (order-free, coalescing, failures logged and dropped). Server only.
- **assistant-ui feedback primitives not used:** they submit through a runtime adapter, keep state
  in runtime message metadata (rebuilt from our projection) and can't clear or take reasons. Own
  buttons with `aria-pressed`, commands `rate-up` / `rate-down` (`readOnlySafe`).
- **For KOBE-276:** `answer_feedback.id` is stable while the rating exists. Suggested case table:
  `(team_id, feedback_id) → answer_feedback ON DELETE SET NULL (feedback_id)` (SQL-only, like
  `threads.schedule_id`), with the copied exchange and the member's consent on the case itself; the
  rating's `run_id` / `entry_id` / `reasons` locate and label the exchange. No consent flag here.
  Locate the exchange by the run (`runs.user_entry_id`), not `entry_id` (a client hint; review N2).
- **Review nits:** `thread_id` = the run's thread is enforced by the only writer (commented in the
  schema, N1); a removed or offboarded member keeps their ratings on others' threads and can't
  clear them any more, like thread content (N6); no break-glass read kind or legal export includes
  ratings or their history yet: follow-up (N5); export index, list limit, bidi filter, PUT rate
  limit left for later (N3, N4, N8, N9).

## Console page (done, on G7's primitives; commit `74853de8`)

- **Ratings** section on the agent's page (`agent-builder/agent-quality.tsx`), so in the Team
  console (`/admin/team/agents/{id}`) and My agents (`/me/agents/{id}`). Shown only once
  `GET /v1/agents/{id}/feedback` answers 200; nothing at all on 403 (members, non-owner builders)
  or 404. Client `lib/admin/api/feedback-totals.ts` (`getAgentFeedbackTotals(teamId, id, window)`;
  the camelized reason keys are mapped back to the contract's codes).
- "Period" select with the three windows only (7, 30 default, 90); a change asks for that window.
- `enough: false` → "Not enough ratings yet" with `min_raters`, no number anywhere. Otherwise
  totals (up, down, positive rate), "Ratings by version" (up, down, rate, reasons by count) and
  "Ratings by model" tables; a null `versions`, `series`, version `reasons` or `models` reads "Not
  enough ratings to break down" (never partial cells). Days: stacked bar chart (inline SVG, legend,
  tooltips) plus the per-day table; the description says days are UTC and today's count tomorrow.
- No link, member, comment or conversation anywhere in the section (tested). No "No ratings yet"
  state: below k the answer can't tell none from few, by design.
- Tests: `components/admin/agent-quality.test.tsx` (hidden on 403/404, below k, breakdowns
  withheld, windows, no links, reason order). Browser: `e2e/browser/tests/agent-ratings.spec.ts`
  (`KOBE_AGENT_ID`, gate1, pending).

- **Pages review (2026-10-17, approved):** S2 fixed: while a new period loads the section shows
  "Loading ratings for the last N days…", never the old numbers; late answers are dropped (tests).

## Open questions (for Chris or the coordinator)

- Readers may rate (above): confirm or switch to owner-only.
- The migration normally lands in its own PR first (ac-2); on the group branch it is its own commits
  (`9e53b109`, review fixes in 0110/0111). Opus DB review: approved after two rounds (B1, S1-S3, R1-R3 fixed).
- gate1: deploy the group branch, then run `e2e/browser/tests/answer-feedback.spec.ts` and check the
  score on the run's trace in Langfuse (ac-5).

## Evidence (acceptance criteria → test or command output)

- ac-1: `services/server/src/answer-feedback.db.test.ts` (rate, change, clear, reload, one per run
  and member, team- and project-share readers, other team, Trash), `apps/web/components/chat/answer-feedback.test.tsx`;
  browser spec `e2e/browser/tests/answer-feedback.spec.ts` (gate1, pending).
- ac-2: `packages/db/drizzle/0108_answer_feedback.sql`, `0109_answer_feedback_rls.sql`;
  `packages/db/src/answer-feedback.db.test.ts`; probe fixture `probe-fixtures/conversations.ts`
  (probe and catalog suites green); Opus DB review pending.
- ac-3 (met): API and tests (`answer-feedback.db.test.ts` "totals": minimum raters, one-rater agent,
  caller not counted, personal and gallery agents; `agents/feedback-routes.test.ts`); console page
  `components/admin/agent-quality.test.tsx` (2026-10-17); gate1 spec `agent-ratings.spec.ts` pending.
- ac-4: Trash purge pass, silent holds (owner and rater), export (`answer-feedback.db.test.ts`); run,
  thread and team cascades, hold history, break-glass reads by team/user/thread grant, read-only,
  nothing after expiry (`packages/db/src/answer-feedback.db.test.ts`).
- ac-5: `packages/telemetry/src/scores.test.ts`, `services/server/src/feedback/scores.test.ts`,
  `answer-feedback.db.test.ts` "Langfuse scores" and "score export queue"; gate1 check pending.
