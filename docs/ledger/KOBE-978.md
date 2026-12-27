# KOBE-978: Sparklines in the console metric tiles

- **Status:** merged (PR #954)
- **Branch / worktree:** `kobe-978` in `../Kobe-wt978`
- **Depends on:** KOBE-977 (branched from `kobe-977`, PR #946, still in the merge queue when this
  branch was cut); KOBE-852 (the tiles)

## Plan

Chris's decisions SP-1..SP-4 (2026-12-11, in the ticket) are final.

- Server: `GET /v1/team/summary` and `GET /v1/site/summary` take `days` (7 | 30, default 7) and
  `tz` (IANA, default UTC; 400 `invalid_request` otherwise). Each numeric tile (runs, failures,
  usage, approvals, provider_errors) gets `data.trend = {points: [{day, value}], previous}`; the
  body gets `range: {days, timeZone}`. `services/server/src/admin-summary/trends.ts`: one grouped
  query per source (runs, run_usage, approvals) per team, bounded below by local midnight of the
  previous period's first day; zero-fill and the split into current points / previous total in
  JS. The Site adds the Workspaces' series day by day (scanTeams, one savepoint per part, as for
  the figures). Cache key now includes range and time zone.
- Web: `components/ui/sparkline.tsx` (reusable, inline SVG, theme tokens, aria-hidden drawing +
  sr-only summary, focusable group with arrow-key / pointer tooltip, Escape hides),
  `components/admin/summary-trend.tsx` (headline total, change badge, 7d | 30d switch,
  `useTrendRange`), `lib/admin/trend.ts` (change, words).
- Preference: `console_trend_days` (7 | 30) in `@kaiju/protocol` ui preferences (additive,
  optional key); the page waits for the stored preferences before its first fetch.

## Decisions

- Metric per tile: runs, failed runs, spend (USD, from run_usage), approvals asked, provider
  errors. Conversations are not summed per day (a conversation spans days), so no series.
- The headline total is the range total (calendar days, today so far); the 24 h / 7 d table stays.
- Change tones: failures and provider errors down = good (status green), up or "new" = bad
  (status red); runs, spend, approvals neutral (muted). Previous 0 and current 0 shows "0%".
- Unknown time zones are refused (400) rather than silently using UTC.
- Index check: trend queries EXPLAINed in `admin-summary.db.test.ts` over 30 days + 30 before
  with three months of older history: `runs_team_created_idx`, `run_usage_team_at_idx`,
  `approvals_team_created_idx`, no seq scans. (Without older history a seq scan is the right plan,
  so the test seeds it.) The index test's timeout went 120 s → 180 s.
- The protocol key ships in this PR (additive optional key), not a separate contract PR.

## Review (one round, Sonnet)

- MEDIUM fixed: any `tz` is its own cache entry, so trying many zones could force a scan of every
  Workspace each time. Answers computed for a user rather than read from the cache are now limited
  to 6 a minute per user (`SUMMARY_MISS_LIMIT`, `ttlCache.has`); tested in `trends.db.test.ts`.
- MEDIUM fixed: the headline said "in 7 days" beside the table's rolling 7 d. It now reads "over 7
  calendar days", and the guide explains the difference.
- MEDIUM dismissed: indexes on runs/approvals exist (`runs_team_created_idx`,
  `approvals_team_created_idx`); EXPLAIN-checked over 60 days.
- LOWs fixed: the switch's accessible name is its visible "7d"/"30d" (label in name); Escape hides
  a hover tooltip from anywhere.
- LOWs left as follow-ups (PR body): no "updating" state while a new range loads; Node vs Postgres
  tzdata mismatch fails the tiles rather than falling back to UTC; status-colour contrast at
  text-sm not checked across every preset.

## Docs

- Guide: `docs/guide/admin/team-admin.md` (new "Trends" section), `docs/guide/admin/site-admin.md`
  (Health and usage). Release note `docs/release-notes/2026-12-15-1042-console-sparklines.yaml`.
- `docs/rate-limits.md`: the answer cache key. Browser spec `e2e/browser/tests/console-sparklines.spec.ts`
  (README entry).

## Evidence

- `services/server`: `trends.test.ts` (5), `trends.db.test.ts` (6: Auckland vs UTC days, empty
  days, previous period, 30 days, RLS scoping, Site sums, 400s), `admin-summary.db.test.ts` (9),
  `me-preferences.db.test.ts`.
- `apps/web`: `sparkline.test.tsx` (7, axe), `summary-tiles.test.tsx` (axe, switch, stored range),
  `lib/admin/trend.test.ts`, `lib/shell/preferences.test.ts`. `packages/protocol`:
  `ui-preferences.test.ts`. `packages/guide` tests; `node scripts/check-release-note.mjs` ok.
- Browser spec not run against gate1 yet (needs a deploy).
