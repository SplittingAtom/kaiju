# KOBE-1049 part 3: optimization and benchmarking study

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (#1025 study + measurement fixes on `kobe-1049-bench`, #1026 poller on
  `kobe-1049-poller`)
- **Branch / worktree:** `kobe-1049-bench`, `kobe-1049-poller` in `../Kobe-wt1049-bench`
- **Depends on:** KOBE-525 (perf run), KOBE-966/979/1004 (Postgres load and sizing)

## Plan

1. Baseline (method, environment, build, numbers): `docs/perf/baseline-2027-01.md`.
2. Findings, applied changes with before/after, proposals: `docs/reviews/performance-2027-01.md`.
3. Clear, low-risk optimizations in small PRs, tests first; larger ones as proposals.

## Decisions

- **Measurement only on the test install.** No configuration change, no deploy: `pg_stat_statements`
  is not loaded and loading it needs a Postgres restart, so the hottest statements come from a
  `pg_stat_activity` sampling profile (`docs/perf/pg-activity-sample.sql`) plus table statistics
  (`docs/perf/pg-table-stats.sql`) and the 1 s slow log. Plans on the dev Postgres (throwaway
  migrated database, app role, RLS).
- **KOBE-979 harness not re-run**: it needs a Helm change (stub model egress) and loads the install;
  its 30/60-session numbers are reused and labelled as such.
- **Applied A1 (poller PR):** the connector task poller checks `taskWorkOf` (one `EXISTS` pair)
  before the orphan delete and the claim. Chosen over a longer idle tick (it would delay a member's
  Stop and the first poll) and over skipping `withTeam` (RLS: no cross-team read). Plan+exec per
  idle Workspace pass 1.83 → 0.30 ms on the dev Postgres.
- **Applied A2:** `kaiju_sandbox_wake_duration_seconds` gets its own buckets (2.5 s steps around the
  20 s budget); the series' `le` values change, the documented query is unchanged.
- **Applied A3:** `measure.perf.ts` treats an empty `KAIJU_PERF_IDS` as none (the coordinator's
  script always passes the variable, so the perf run crashed before loading a page).
- **Not applied, proposed:** bundle budget and root-layout split (P1), CLS fixes (P2), field web
  vitals metrics (P3), `pg_stat_statements` (P4), gateway overhead metric (P5), send step timing
  (P6), reaper and probe deduplication (P7, P8), CI queue (P9), other sweeps (P10), `withTeam`
  round trip (P11: tenancy guard area, needs its own review), unused indexes (P12).

## Docs and release note

- `docs/metrics.md`: the wake histogram's buckets (operator doc).
- No guide page: nothing a member, Workspace admin, Site admin or in-sandbox agent sees or can do
  changes (a background poller's statements, a metric's buckets, a test tool).
- release-note: none (no user-visible change).

## Open questions (for Chris or the coordinator)

- Load `pg_stat_statements` on the test install (Postgres restart)? (P4)
- Scrape Bifrost's metrics on the test install (`metrics.bifrost.enabled`)? (P5)
- After the deploy: rerun the activity sample to confirm A1, and read the wake p95 after a day.

## Evidence (acceptance criteria → test or command output)

- ac-3 baseline: `docs/perf/baseline-2027-01.md` (method, environment, build `122226-0`, numbers).
- A1: `services/server/src/mcp/tasks/connector-tasks.db.test.ts` "an idle Workspace's tick" (3
  tests, red before the change: `['delete', 'claim']` for an idle Workspace), whole file 16/16.
- A2: `packages/telemetry/src/metrics/catalog.test.ts` "resolves sandbox wakes around the 20 s
  cold-start budget" (red before: no `12.5` bucket); `src/metrics/` 59/59.
- A3: the perf run, 2 passed, 375 page loads (before: `SyntaxError: Unexpected end of JSON input`).
