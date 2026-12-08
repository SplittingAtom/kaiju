# KOBE-930: System health SH-3: database, services and security checks

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-930-system-health` in `../Kaiju-wt930`
- **Depends on:** KOBE-928 (SH-1 engine, merged); runs beside KOBE-929 (SH-2)

## Plan

19 checks in `services/server/src/system-health/checks/{data,services,security}/`, registered
with one import + spread (`checks/sh3.ts` → `SYSTEM_CHECKS`); thresholds in
`checks/sh3-thresholds.ts`, spread into `thresholds.ts` (one line per table); sources added to
`SystemCheckContext` by module augmentation (`checks/sources.ts`), built by
`checks/sources-build.ts` and spread into the runner's sources in `startup/process-jobs.ts`.

## Decisions

- **No migration.** `pg_long_tx` asks `pg_has_role(current_user, 'pg_read_all_stats', 'USAGE')`
  (or superuser) in the same query; without it: unknown "Needs pg_read_all_stats" (db test
  revokes/grants on the test app role). No `SECURITY DEFINER`, no team setting outside
  `scanTeams()`/`withTeam()`.
- **Each check = read + pure `rate*()`**; ratings are unit-tested per status, reads in
  `checks/sh3.db.test.ts`. Labels are fixed sentences; a failing source gives a fixed reason.
- **`migrations`:** `drizzle.kobe_grants_applied` (the only `drizzle` table the app role reads)
  vs the newest `when` in the image's journal. Behind red, ahead yellow.
- **`pg_size`:** slow check; one sample a day kept 8 days in `site_settings`
  `system_health.pg_size_samples` (added to `JOB_SETTING_KEYS`, so restore still accepts a
  started site). Yellow on >20 %/week growth; never red (free disk unknown).
- **`pg_replication` / `backup_age`:** CNPG `Cluster` get + `Backup` list via the SH-1 Role; new env
  `KAIJU_SYSTEM_HEALTH_CNPG_CLUSTER` (`<fullname>-pg`, only with `postgres.mode=cnpg` and
  `systemHealth.cnpg.enabled`; chart + config tests). Red also when >1 instance set and only the
  primary is ready. External Postgres: unknown "Not visible to Kaiju".
- **`audit_chain`:** `AuditAnchorLogger.verification()` (new): this replica's last verified range;
  sticky `broken` → red; yellow when nothing verified for 48 h (measured from start before the
  first verification).
- **`connectors`:** yellow while any registered connector has `refresh_skipped`; red once the
  check's own `system_health_latest` row has been yellow for `failingMinutesRed` (60). No per-
  connector "failing since" exists, so this is per-check, not per-connector.
- **Proxies:** `egress_proxy`, `mcp_proxy`: GET `/healthz` (2 s, `redirect: error`); egress only
  with a sandbox runtime, MCP only with `KAIJU_MCP_PROXY_URL`.
- **`embeddings` / `audit_forwarding`:** not configured → green "No embedding model set" /
  "Not configured" (not unknown: nothing to check). `mail` without SMTP → unknown (spec).
- **`audit_forwarding`:** red on `failing` (5 failures in a row, as the page shows) or lag > 2 h;
  yellow on `retrying`, `pending` or lag > 15 min. The stored error is never read.
- **`mail`** (slow): both outboxes; "failed in the last hour" = `last_error` set and the last
  attempt (`next_attempt_at`) in the hour; red when the 5 newest settled sends all failed.
- **`scheduler`** (`schedules_due_idx`) and **`workspace_sync`** (slow; `pending_since`, PK) scan
  working Workspaces with `scanTeams()`; Site totals only.
- **`tls_expiry`** (slow): TLS handshake to `KAIJU_PUBLIC_URL` (chain + name checked as a browser
  would); unreachable → unknown, invalid → red. **`break_glass`**: open approved grants (team and
  Site), yellow, never red. **`sso`**: stub, unknown "Not checked yet" (KOBE-626/631).
- **Per-provider Details:** `providerDetails(db, now)` (export of `checks/services`): last hour's
  calls/errors per gateway provider; computed on request, not stored (no details column).
- **Runner (KOBE-928 review item):** `write()` now re-reads the row `FOR UPDATE` in its
  transaction, so a replica that lost the lock mid-pass does not record a transition twice (db test).
- **SH-1 tests touched:** `checks.test.ts` pins only the first six ids and allows slow intervals.

## Left to SH-4 (KOBE-931) to document

- Each new check's row, threshold keys (`systemHealth.thresholds.<id>.<key>`, see
  `sh3-thresholds.ts`) and anchors `#pg-connections` … `#sso`.
- Install guide: `GRANT pg_read_all_stats TO <app role>` for external Postgres, and that this
  role also sees other sessions' query text in `pg_stat_activity`.
- `tls_expiry` needs the server to reach its own public URL; with
  `server.networkPolicy.restrictEgress` it may answer unknown unless egress allows it.
- `backup_age`/`pg_replication` need `postgres.mode=cnpg` + `systemHealth.cnpg.enabled`.
- The page's `model_providers` Details table should call `providerDetails()`.

## Open questions (for Chris or the coordinator)

- The home tile's worst status ranks unknown above green: `sso` (stub), `mail` without SMTP,
  `pg_long_tx` without the grant and external-Postgres `backup_age` make it unknown on many
  installs. Should the tile/summary ignore "not configured" unknowns?
- Recorded by the coordinator on SH-3, not changed: the scheduler shares the team-namespace reads.

## Evidence (acceptance criteria → test or command output)

- ac-1: `checks/data/data.test.ts`; `checks/sh3.db.test.ts` (connections, long tx with and
  without `pg_read_all_stats`, migrations, size samples, EXPLAIN with `enable_seqscan = off`);
  `audit/audit-anchor.db.test.ts` (verification).
- ac-2: `checks/services/services.test.ts`; `sh3.db.test.ts` (budget, connectors, scheduler,
  sync, embeddings, provider Details, mail, plans).
- ac-3: `checks/security/security.test.ts` (TLS ratings, unreachable probe, healthz probe, sso stub).
- ac-4: `system-health/output-hygiene.test.ts`: SH-3 fixtures, SH-1 fixtures, and every
  registered check (SH-2's included once merged) against hostile sources and DB.
- Chart/config: `charts/kaiju/tests/system-health.test.ts`, `core/config.test.ts`.
