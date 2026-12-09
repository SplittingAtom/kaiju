# KOBE-949: System health SH-3 follow-ups: mail check index, per-Workspace walks, first-insert race

- **Status:** in review (migration PR first, then the feature PR stacked on it)
- **Branch / worktree:** `kobe-949-mail-indexes` (migration only) and `kobe-949-sh3-followups` in
  `../Kaiju-wt949`
- **Depends on:** KOBE-930 (SH-3), KOBE-948 (`not_configured`)

## Plan

1. Migration `0283_system_health_mail_indexes.sql` (own PR): SQL-only partial indexes, built
   CONCURRENTLY (`-- kobe:no-transaction`), on the outboxes' settled attempts.
2. Mail check reads through them; team-table reads of the fast checks batched; runner writes
   serialised.

## Decisions

- **(1) Mail index.** `notification_emails_settled_idx` on `(team_id, coalesce(sent_at,
next_attempt_at))` and `budget_alert_emails_settled_idx` on `coalesce(sent_at,
next_attempt_at)`, both partial on the settled-attempt predicate. `mail.ts` writes that predicate
  once (`SETTLED`, word for word the index's) and both reads (recent attempts, failures of the last
  hour) now range over the index key; the failure count reads `coalesce(...) >= since`, which for a
  never-sent row is `next_attempt_at` as before. SQL-only like `runs_team_created_idx`, so no
  snapshot change; schema files carry a comment.
- **(2) Per-Workspace walks: `scanTeams()` batching, no Site-level query.** Team tables are behind
  FORCE RLS for the non-owner app role and CLAUDE.md allows no new team setter, so a single
  Site-level query is not allowed. Correction to the review: `scanTeams()` is one transaction for
  all Workspaces (a `set_config` plus the visit's queries per Workspace), so the transaction count
  per cycle was already bounded; the cost that grows is statements. Now the scheduler and embeddings
  checks share one pass per runner pass (`readTeamActivity`, memoised per check context by
  `teamActivityOf`) with one statement per Workspace (`teamActivityQuery`: oldest due schedule for
  working Workspaces + embedding calls). Fast cycle: 3 scans / 6N statements per minute -> 2 scans
  (this + SH-1's provider calls) / 4N. Slow checks (mail, workspace sync, volumes) stay on their own
  10-minute scans. The cycle is not slowed.
- **SH-1 provider calls left in its own scan.** `siteProviderCalls` lives in `runner.ts`, and the
  brief keeps runner changes to the write race while #879 is open. Folding it into
  `readTeamActivity` is a two-line follow-up once #879 has merged (would make the fast cycle one
  scan, 2N statements).
- **(3) Write race.** `write()` takes `pg_advisory_xact_lock(hashtextextended('kaiju.system-health.write', 0))`
  first, so two replicas' writes serialise even before a check's first row exists; then a result
  is skipped (never overwrites, never records a transition) when another writer changed the row
  after this pass read the table and its `checked_at` is not older than this pass's `now`. Only
  rows changed since the pass's read count, so a row written with the database clock (tests) or
  under small replica clock skew is replaced as before (first version compared every row and
  failed `site-system-health.db.test.ts` after #879 merged). Distinct from the session-level pass
  lock `kaiju.system-health`.
- #879 merged before this went ready: `scripts/onto-main.sh` on both branches (migration
  regenerated as 0283, no conflict in `runner.ts`).

## User-facing docs

None needed: no label, threshold, status or page changes; the Mail check counts the same failures
and the guide describes behaviour, not query plans or runner locking.

## Open questions (for Chris or the coordinator)

- Fold SH-1 `siteProviderCalls` into the shared pass after #879 merges (follow-up above)?

## Evidence (acceptance criteria → test or command output)

- **ac-1:** `sh3.db.test.ts` "reads each team table through an index" (notification outbox reads
  match `notification_emails_settled_idx`, no Seq Scan) and "reads the Site's email outbox through
  its settled-attempt index" (`budget_alert_emails_settled_idx`).
- **ac-2:** `sh3.db.test.ts` "the fast checks read every Workspace in one shared pass": one
  transaction; one more Workspace adds exactly 2 statements and no transaction; scheduler +
  embeddings in one `runSystemChecks()` cost the same as one `readTeamActivity`. EXPLAIN of
  `teamActivityQuery` uses `schedules_due_idx` and `run_usage_*_at_idx`.
- **ac-3:** `sh3.db.test.ts` "runner writes from two replicas": two concurrent first runs record
  one `null -> red` transition and keep the newer `checked_at`; an older result written after a
  newer one leaves the newer row and records no transition. Both failed before the fix (2
  transitions; `red` overwrote `green`).
- `pnpm --filter @kaiju/server` DB tests under `src/system-health` + `site-system-health`: 39
  passed; unit tests `src/system-health`: 205 passed.
