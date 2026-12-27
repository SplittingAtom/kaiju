# KOBE-852: AO-3: Health and telemetry summary tiles on the console homes

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #753); earlier: in review (committed on the branch; the coordinator pushes and opens the PR)
- **Branch / worktree:** `group-154-admin-overview-health` in `../Kobe-g154`, stacked on
  `group-152-admin-overview-attention` (KOBE-850, which holds KOBE-851)
- **Depends on:** KOBE-850 (attention area, cache, reconcile record), KOBE-851 (metrics reader)

## What was built

- **Server** `services/server/src/admin-summary/`: `queries.ts` (one aggregate per figure, exported
  for EXPLAIN), `team.ts` (tile registry with a permission and detail link per tile, one
  `withTeam()` transaction, a savepoint per tile), `site.ts` (one `scanTeams()` pass with a
  savepoint per part; sums, top 5 by spend and by failure rate, system health), `tiles.ts`.
- **Shared system health module** `services/server/src/system-health/checks.ts` (registry
  `SYSTEM_CHECKS`, `runSystemChecks`, `worstStatus`; each check green/yellow/red/unknown with a
  label, 3 s timeout, never throws) and `deployments.ts` (Kaiju's Deployments, 15 s cache). The
  KOBE-851 metrics reader got `nodeStatus()` (Node conditions from the same cached Node list as
  its capacity; works without metrics-server). Team reconcile check reads KOBE-850's
  `sandbox.team_reconcile.last` record.
- **Routes** `routes/admin-summary.ts`: `GET /v1/team/summary` (403 when no tile is permitted),
  `GET /v1/site/summary` (`site.usage.read` tiles; `system_health` needs `site.settings.manage`).
  20 per minute per user (`admin-summary:<user>`), answers cached 60 s (per team + permission set;
  per tile set on the Site), `cache-control: private, no-store`. OpenAPI catalog entries; route
  inventory snapshot updated; `docs/rate-limits.md` row.
- **Migration** `0264_admin_summary_indexes` (no-transaction, CONCURRENTLY): `runs (team_id,
created_at)` and `approvals (team_id, created_at)`; upgrade note in `docs/install.md`.
- **Chart**: release-namespace Role gets `apps deployments [list]` (read-only) for the services
  check; `charts/kaiju/tests/sandbox.cluster.test.ts` updated.
- **Web** `components/admin/summary-tiles.tsx` + `system-health-tile.tsx`
  (+ `lib/admin/api/summary.ts`), rendered from `overview.tsx` below the active sessions; polls
  every 60 s via KOBE-851's `useVisiblePoll` (paused while hidden), skips a tick while a request is
  pending, keeps the last answer on a failed poll. The Team audit view now honours
  `?category=<category>` (the Failures and Approvals tiles link to it filtered).
- **Docs**: guide `admin/team-admin.md` and `admin/site-admin.md` ("Health and usage"),
  `whats-new.md`. No "For agents" change (nothing an in-sandbox agent sees changed). No audit
  events (read-only views). Browser spec `e2e/browser/tests/admin-summary.spec.ts` (not run).

## Decisions

- **Windows** are rolling (now − 24 h, now − 7 d) as bound timestamps, so every count is a range
  scan of a `(team_id, time)` index.
- **Runs** are `kind = 'message'` runs; **failed** is `status = 'failed'`; conversations = distinct
  threads with a run in the window. Failure rate on the Site = failed / runs over 7 d, only for
  Workspaces with at least 5 runs.
- **Failed tool calls** = `tool.result` events with `is_error` of the window's runs (per-run PK
  reads; D18 keeps events 7 days after a run ends, so the 7 d window is complete). Workspace only:
  the Site leaves them out (`null`) to keep the scan cheap.
- **Provider errors** = `run_usage` rows with status ≥ 500 or 429, grouped by the gateway provider
  (`<provider>/<model>` prefix).
- **Budget**: the team row's monthly USD (else tokens) against this UTC month's
  `model_spend_daily`; the Site uses `site_model_limits` / `site_model_spend_daily`.
- **Approvals**: answered = decided by a person (expiries are not answers); median via
  `percentile_cont`. The Site shows counts only (medians don't add up across Workspaces).
- **Top skills** exclude members' personal skills (names are the owner's; the per-skill usage
  view shows them only to the owner).
- **Tile links**: no failed-runs list exists, so Failures links to the audit view filtered to the
  `run` category (interrupted/cancelled/budget-stopped are audited; plain failures are not, said
  in the guide); Approvals to `?category=approval`; runs, usage, provider errors to Usage; skills
  to Skills; Site Workspaces to `/admin/site/teams#team-<id>`. `system_health` has no link until
  KOBE-637 (`SYSTEM_HEALTH_HREF` in `admin-summary/site.ts`).
- **Per-tile permissions** (Workspace): runs `team.members.manage`, failures and approvals
  `team.audit.read`, usage and provider errors `team.budgets.manage`, skills
  `team.skills.installs.manage`.
- **System checks**: nodes (red: NotReady or DiskPressure; yellow: memory/PID pressure or cordoned),
  Kaiju services (red: a Deployment with 0 available; yellow: below desired), Postgres (red:
  unreachable; yellow: > 1 s), team reconcile (red: failed > 0; yellow: stale; unknown: never),
  model providers (red: gateway sync error, or ≥ 50 % of the last hour's calls failed; yellow ≥
  10 %; fewer than 5 calls → green). Worst status ranks unknown between green and yellow.
- **Disk 80/90 %** is not computable from the Node object (usage needs kubelet stats via
  `nodes/proxy`, a broad grant). DiskPressure (the kubelet's eviction threshold) maps to red; a
  percentage check is left for KOBE-637 (open question).

## Review 2026-11-28 (coordinator, review-g154.md)

- **M1 fixed**: partial index `run_events_tool_result_idx` (team_id, run_id, is_error flag) WHERE
  type = 'tool.result', added to 0264 (not merged anywhere yet), CONCURRENTLY; the tool-call count
  is index-only. EXPLAIN test seeds 180k run_events (90 % text deltas) and asserts the partial
  index, no `run_events_pkey`, no seq scan.
- **L1 fixed**: run_usage plans must use `run_usage_team_at_idx`; approvals, top skills and tool
  calls are EXPLAINed too (approvals seeded over four months).
- **L2 fixed**: tool calls count message runs only, like the failed-run share.
- **L3 fixed**: no `model_gateway_state` row → unknown; settings behind with no attempt in 10 min →
  yellow. Guide table updated.
- **L4 fixed**: a failed `scanTeams()` fails the Workspace tiles only; system health still runs.
- **L5 fixed**: run and usage figures are queried once per summary and shared by their two tiles.
- **L6 skipped** (disk 80/90 %: needs `nodes/proxy`; for KOBE-637), **L7** (spec runs on gate1).
- Fresh start: this code writes nothing to `site_settings`. After KOBE-850 fe982c272 the reconcile record exists only while failing: no record = green "No reconcile failures" (db test checks site_settings stays empty).

## For KOBE-637 (the coordinator please note this on KOBE-637; agents don't touch Hadron)

Extend `services/server/src/system-health/checks.ts`: append `SystemCheckDef`s to `SYSTEM_CHECKS`
(or pass a longer list to `runSystemChecks`), add sources to `SystemCheckContext`; the Site tile
picks them up and its worst status follows. Set `SYSTEM_HEALTH_HREF` in `admin-summary/site.ts`
to the new page. Candidates: disk percentages, the KOBE-811 ingress check, backups, cert expiry.

## Open questions (for Chris or the coordinator)

- Disk 80/90 %: grant `nodes/proxy` (kubelet stats) in KOBE-637, or keep DiskPressure only?
- A failed-runs list (activity page) would be a better target for the Failures tile than the
  audit view; worth a follow-up ticket?
- Site provider errors carry no per-provider list (would need a second query per team).

## Evidence (acceptance criteria → test or command output)

- **ac-1** `admin-summary/admin-summary.db.test.ts` "shows runs, failures, usage vs budget,
  approvals, provider errors and top skills" (exact figures per window, hrefs);
  web `components/admin/summary-tiles.test.tsx` (tiles, Details links, budget link, failed tile).
- **ac-2** db test "sums the Workspaces, ranks the top five and summarises system health" (fake
  Node/Deployment objects, reconcile record; worst = yellow); `system-health/checks.test.ts` (each
  check, worst status, timeout/throw → unknown); `deployments.test.ts`; `metrics.test.ts`
  (nodeStatus); web Site test (status text, ranking links, no link without KOBE-637).
- **ac-3** db tests: "counts only the team's own rows" (each query inside `withTeam(finance)` asked
  for marketing returns nothing); "shows a tile whose query fails as an error" (REVOKE on
  approvals); "reads a seeded large run_usage and runs through their indexes" (120k run_usage +
  60k runs, ANALYZE, EXPLAIN as the app role: no `Seq Scan on run_usage`/`runs`,
  `run_usage_team_at_idx` and `runs_team_created_idx` used); "limits refreshes per user"; cache
  60 s in the routes.
- **ac-4** `e2e/browser/tests/admin-summary.spec.ts` written, not run (coordinator runs it on
  gate1 after deploy).
- **ac-5** guide `admin/team-admin.md#health-and-usage`, `admin/site-admin.md#health-and-usage`,
  `whats-new.md`.
