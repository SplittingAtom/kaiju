# KOBE-928: System health SH-1: checks engine, record tables and RBAC

- **Status:** merged (PRs #857, #859); earlier: in review (migration PR #857, feature PR stacked on it)
- **Branch / worktree:** `kobe-928-system-health-tables` (migration only) and
  `kobe-928-system-health-engine` (feature, stacked) in `../Kaiju-wt928`
- **Depends on:** KOBE-852 (registry); spec `docs/specs/system-health.md` (D1–D8 binding)

## Plan

1. Migration PR: `system_health_latest`, `system_health_transitions`, `system_job_runs` (Site
   tables in `tenancy/platform.ts`; app role may not UPDATE a transition), db test.
2. Feature PR: thresholds, check metadata, runner, job record, tile from the record,
   `site.health.view`, chart values/RBAC/egress, tests.

## Decisions

- **Runner lock:** per-tick try-lock (`kaiju.system-health`, `createPgReconcileLock`) plus "run only
  checks whose `checked_at` is older than their interval (5 s slack)". A second replica that gets
  the lock right after a pass finds nothing due, so it runs no check (db test); failover is
  automatic at the next tick of any replica. Ticks every 30 s; checks are fast (60 s) or slow (10 min).
- **Stale results:** the reader answers `unknown` ("Not checked recently") for a row older than
  3× its check's interval, so a dead runner never shows an old green.
- **Tile:** reads `system_health_latest` under `site.health.view` (was `site.settings.manage`);
  no checks run in the request. `providerCalls` now comes from the runner's own `scanTeams()`
  count of the last hour's `run_usage` (5xx/429), not the summary's scan.
- **`AppOptions.systemHealth` removed:** the Kubernetes readers are built by the runner job
  (`process-jobs.ts`, server process only). It has its own metrics reader instance (own cache),
  not the console's; one Node list a minute at most.
- **Thresholds:** `thresholds.ts` defaults; chart `systemHealth.thresholds.<check>.<key>` →
  `KAIJU_SYSTEM_HEALTH_THRESHOLDS` (JSON); zod strict, yellow ≤ red, invalid fails startup with
  paths only. Existing constants (`SLOW_DB_MS`, `PROVIDER_ERROR_*`, `GATEWAY_BEHIND_MS`) moved there.
- **Job record names and intervals:** `audit-anchor` (300 s), `audit-pii` (600 s),
  `audit-forwarding` (15 s, only when configured; a pass another replica ran is not recorded),
  `connector-refresh` (chart seconds; same), `team-reconcile` (chart seconds; failed namespaces →
  `partial`; not recorded when the interval is 0), `budgets` (30 s; this is the "usage roll-ups"
  job of §5.4: the budget sweep keeps the spend roll-ups' alerts, a failed team → `partial`),
  `retention-table-sweeps`, `retention-file-versions`, `retention-memory` (86 400 s, recorded when
  a nightly pass completes; a failed step for any team → `partial`).
- **Error classes:** fixed set `timeout | database | kubernetes | network | partial | other`
  (DB check constraint too); never a message.
- **Restore:** the three tables are in `STARTUP_SEEDED_ROWS` (rows `true`): a started fresh site
  writes them, and `kaiju restore` must still accept it. They stay in backups.
- **Chart (6.1):** Role `<fullname>-system-health` in the release ns, bound to the **server SA
  only**: `pods` list (`systemHealth.rbac.releasePods`), CNPG `clusters` get + `backups` list
  (`postgres.mode=cnpg` and `systemHealth.cnpg.enabled`). Manager ClusterRole (per team ns):
  `sandboxwarmpools` get/list, `persistentvolumeclaims` list (`systemHealth.rbac.teamReads`).
  Longhorn Role in `systemHealth.longhorn.namespace`: `longhorn.io volumes` list (off by default).
  No write verb, no `nodes/proxy`, no cluster-wide pods (tests).
- **D4:** CNPG managed role `kobe_app` now `inRoles: ["pg_read_all_stats"]` (chart test updated).
- **Prometheus:** `systemHealth.prometheus.{url,bearerTokenSecret,namespaceSelector,podSelector,port}`;
  env `KAIJU_SYSTEM_HEALTH_PROMETHEUS_URL`/`_TOKEN` parsed by config (unused until SH-2); egress
  rule on the server policy only when a URL and a selector are set.
- Check `docs` anchors point at `/docs/admin/system-health#<id>` (page written by SH-4).

## Left to SH-2 / SH-3 / SH-4

- SH-2: the Prometheus client (config already holds URL/token), compute/storage checks, use of the
  new grants (release pods, warm pools, PVC list, Longhorn).
- SH-3: database/services/security checks; the install-guide `GRANT pg_read_all_stats` for
  external Postgres; CNPG clusters/backups reads (grant is in place).
- SH-4: page and API, Refresh, attention card, admin MCP tool, every guide page of spec §9
  (incl. install-guide `systemHealth.*` values and RBAC, site-admin.md tile/permission note),
  `SYSTEM_HEALTH_HREF`. **No guide change in SH-1:** members see nothing new; the tile is the same
  for the same people (Owner and Admins), and the new values are documented with the page.

## Review (Opus, coordinator) follow-ups

- Fixed here: CNPG `clusters` get limited to `resourceNames: [<fullname>-pg]`; a Prometheus
  `namespaceSelector` without a `podSelector` fails the render (chart tests).
- Recorded on SH-3 by the coordinator, not changed here: a duplicate transition row if the lock
  connection is lost mid-write; the scheduler shares the team-namespace reads (manager role is
  bound for both SAs); `pg_read_all_stats` also shows other sessions' query text (note for the
  install guide).

## Open questions

- A job removed from an install (e.g. audit forwarding switched off) keeps its row and turns red
  after 3× its interval. Delete stale rows on config change, or ignore rows untouched for N days?
- Retention paused (`retention.paused`) turns the retention jobs red after 3 days: wanted?

## Evidence

- ac-1: `system-health/thresholds.test.ts`, `checks.test.ts` (metadata, ids/titles kept),
  `core/config.test.ts` (invalid override fails start).
- ac-2: `system-health/system-health.db.test.ts` (latest + transitions, second replica runs
  nothing, stale → unknown, 30-day sweep in the retention pass); `packages/db/src/system-health.db.test.ts`.
- ac-3: `checks.test.ts` background_jobs green/yellow/red/unknown; job record db tests (track,
  GREATEST, never fails the job, retention jobs).
- ac-4: `charts/kaiju/tests/system-health.test.ts` (exact rules, bindings, no writes/nodes/proxy).
- ac-5: `authz/permissions.test.ts`; `admin-summary.db.test.ts` tile read from the record;
  `startup-seeds.db.test.ts` (restore still accepts a started site).
