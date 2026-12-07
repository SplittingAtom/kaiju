# Kaiju — System health (Site console)

Status: **draft 2026-12-07 for KOBE-637**. Everything marked _(default)_ is the author's proposal
and stands until Chris decides otherwise (section 8). Builds on the minimal registry of KOBE-852
(AO-3); it extends that registry, it does not replace it.

## 1. Summary

Site admins find trouble by hand today: a node disk past 80 %, an evicted sandbox failing every
wake (KOBE-636), a reconcile failing quietly. **Site administration → System health** is one page
that shows the whole install's health: an overall status, five summary cards (Compute, Storage,
Database, Services, Security), and a checklist of trouble areas, each with a green / yellow / red /
unknown status, the measured value, its threshold, what it means, what to do and a link to fix it.

## 2. What exists today (KOBE-852)

`services/server/src/system-health/checks.ts` holds `SYSTEM_CHECKS`, a list of `SystemCheckDef`
(`id`, `title`, `run(ctx)`), run in parallel by `runSystemChecks()` with a 3 s timeout per check
(`CHECK_TIMEOUT_MS`); a throw or timeout answers `unknown` ("Couldn't check"). `worstStatus()`
ranks green < unknown < yellow < red. Each result is a status plus a one-line label; colour is
never the only signal (the web shows OK / Warning / Problem / Unknown).

| Check             | Source (`SystemCheckContext`)                                                                  | Rule today                                                                                                     |
| ----------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `nodes`           | `metrics.nodeStatus()` (KOBE-851, Node list, cached)                                           | red: NotReady or DiskPressure; yellow: Memory/PID pressure or cordoned                                         |
| `deployments`     | `deployments.list()` (`deployments.ts`, release ns, label `helm.sh/chart=kaiju-*`, 15 s cache) | red: a Deployment with 0 available; yellow: below desired                                                      |
| `postgres`        | `db` (`SELECT 1`)                                                                              | red: unreachable; yellow: > 1 s (`SLOW_DB_MS`)                                                                 |
| `team_reconcile`  | `site_settings` record of KOBE-850 (`readTeamReconcile`)                                       | red: failed > 0; yellow: record stale; green: no record                                                        |
| `model_providers` | `model_gateway_state` row + `providerCalls()` (`run_usage`, status ≥ 500 or 429, last hour)    | red: gateway sync error or ≥ 50 % failed; yellow: ≥ 10 % failed or settings unapplied 10 min; < 5 calls: green |

Kubernetes access today (chart `sandbox-rbac.yaml`, `rbac.yaml`), all read-only where it matters
here: `nodes` list/get (cluster), `metrics.k8s.io` nodes list (cluster) and pods list (team
namespaces), `runtimeclasses` get/list, `persistentvolumes` get, per team namespace `pods`
get/list/delete, `events` list, `persistentvolumeclaims` get, `sandboxclaims` get/list,
`sandboxes` get, `sandboxwarmpools` create/patch (no read); release namespace `deployments` list.

The Site console home shows the result as the **System health** tile (permission
`site.settings.manage`, `admin-summary/site.ts`), with `SYSTEM_HEALTH_HREF = null` until this
page exists. Other existing signals to reuse: the isolation page's RuntimeClass check, the
"Needs your attention" queues (connectors failing their check, site budget past warning,
reconcile failures), the audit anchor/chain code (`audit/anchor.ts`), the audit forwarder state,
the KOBE-636 failure code for an ended sandbox pod (`runs/failure-codes.ts`), and the
`kaiju_job_runs_total` Prometheus counter (no durable record of background job runs exists).

## 3. The page

Route `/admin/site/health`, in the **System** group of the Site console nav. Permission
`site.health.view` (new, level `admin`: Owner and Admins); the home tile moves to the same
permission and links here (`SYSTEM_HEALTH_HREF`).

- **Header:** overall status (worst of all checks, same ranking as today), "Checked 40 s ago",
  **Refresh** (rate-limited, section 5).
- **Cards** (each: status circle with icon and text label, one-line summary of the worst row,
  last checked): **Compute** (nodes, services, sandboxes), **Storage**, **Database**,
  **Services** (models, proxies, mail, scheduler, background jobs, observability), **Security**
  (isolation, TLS, audit). Clicking a card scrolls to its rows.
- **Checklist:** one row per check, grouped under its card, red first, then yellow, unknown,
  green. A row shows status, name, measured value, threshold ("82 % — warn ≥ 80 %, problem ≥ 90 %"),
  a sentence on what it means and what to do, and a link (console page or guide anchor). An
  unknown row shows its reason ("Prometheus not configured", "Kaiju has no permission to list
  Longhorn volumes").
- **History strip** _(default on)_: 24 h of each row's status as 96 fifteen-minute cells
  (worst status in each), so flapping is visible.
- **Details** (disclosure per card): per-node table (Ready, pressures, CPU/memory requested vs
  allocatable, disk %), per-service table (ready/desired, restarts in 24 h, image tag).

Text, not colour, carries the status everywhere (WCAG 1.4.1); circles get `aria-label`.

## 4. Checks and thresholds

Thresholds live in one module (`system-health/thresholds.ts`) as defaults, overridable by Helm
values `systemHealth.thresholds.<check>.<key>` passed to the server as one validated JSON env
(zod, fail fast). A source that cannot be read answers **unknown with its reason, never red and
never green**. "P" = needs Prometheus (section 5.2); without it the row is unknown or falls back
as noted.

### 4.1 Compute

| id                     | Green / Yellow / Red                                                                                        | What to do (link)                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `nodes` (exists)       | as today                                                                                                    | Drain/repair the node (guide: Nodes)              |
| `node_allocation`      | requested CPU or memory vs allocatable: Y ≥ 85 %, R ≥ 95 % on any node (needs pods list cluster-wide, 6.1)  | Add a node or lower Workspace quotas (Teams page) |
| `deployments` (exists) | as today; also covers Bifrost, embeddings, egress/MCP proxy, model gateway, scheduler, web, server          | Inspect the Deployment's events (guide)           |
| `restarts`             | Kaiju pods in the release ns: Y ≥ 3 restarts in 1 h, R any pod in CrashLoopBackOff                          | Read the pod's previous log (guide)               |
| `versions`             | all Kaiju Deployments on the same image tag: Y mixed tags for > 15 min (a stuck rollout)                    | Finish or roll back the upgrade                   |
| `isolation`            | reuse the isolation page check (RuntimeClass handler `runsc`/`kata*`): R missing                            | Isolation page                                    |
| `node_images`          | sandbox and service image present in every Ready node's `status.images`: Y missing on any node              | Import the image on that node (install guide)     |
| `sandbox_pods`         | team-ns sandbox pods Failed/Evicted or Pending > 10 min: Y ≥ 1, R ≥ 5 or any stuck > 1 h                    | Teams page → the Workspace's sessions             |
| `sandbox_wakes`        | runs failed with the KOBE-636 ended-pod code, last hour: Y ≥ 1, R ≥ 5                                       | Guide: sandboxes that won't wake                  |
| `warm_pool`            | each team `SandboxWarmPool` ready vs desired: Y below for > 10 min, R 0 ready for > 10 min (needs get/list) | Check node capacity                               |

### 4.2 Storage

| id                  | Green / Yellow / Red                                                                                        | What to do                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `node_disk`         | P: `node_filesystem_avail_bytes` root fs per node: Y ≥ 80 %, R ≥ 90 %. No P: DiskPressure only (in `nodes`) | Prune images, grow the disk (guide)              |
| `workspace_volumes` | P: `kubelet_volume_stats_used_bytes / capacity` on team PVCs: Y ≥ 85 %, R ≥ 95 %; PVCs Pending: Y           | Grow the volume or ask the Workspace to clean up |
| `volume_loss`       | KOBE-739 lost volumes (existing detection): R ≥ 1                                                           | Guide: lost workspace volumes                    |
| `longhorn`          | only when Longhorn CRDs exist and `systemHealth.longhorn.enabled`: Y any volume `degraded`, R `faulted`     | Longhorn UI                                      |
| `object_store`      | every 10 min: HEAD bucket + PUT/DELETE of `kaiju-health/<server-id>` probe: R fails, Y > 5 s                | Check S3 credentials and endpoint (guide)        |
| `sandbox_evictions` | team-ns events `Evicted` (ephemeral storage) last 24 h: Y ≥ 1, R ≥ 10                                       | Raise sandbox temp limits (chart values)         |

### 4.3 Database

| id                  | Green / Yellow / Red                                                                                            | What to do               |
| ------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------ |
| `postgres` (exists) | as today                                                                                                        | —                        |
| `pg_connections`    | `count(*) pg_stat_activity` vs `max_connections`: Y ≥ 75 %, R ≥ 90 %                                            | Raise max or pool size   |
| `pg_size`           | `pg_database_size`, plus 7-day growth from history: Y growth > 20 %/week, R free disk unknown → never red alone | Retention settings       |
| `pg_long_tx`        | oldest `xact_start` of active / idle-in-transaction: Y > 5 min, R > 30 min (needs `pg_read_all_stats`, 6.2)     | Guide: long transactions |
| `migrations`        | applied journal head vs the head bundled in the server image: R behind, Y ahead (rollback)                      | Run the migrate Job      |
| `pg_replication`    | CNPG only: `Cluster.status.readyInstances` vs instances: Y below, R 0 replicas when > 1 configured              | CNPG docs                |
| `backup_age`        | CNPG: last `Backup` succeeded: Y > 26 h, R > 72 h or last failed; external Postgres: unknown ("not visible")    | Backup and restore page  |
| `audit_chain`       | reuse the audit anchor verification (last verified range): R broken chain, Y not verified in 48 h               | Guide: audit integrity   |

### 4.4 Services

| id                           | Green / Yellow / Red                                                                                                | What to do                 |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| `model_providers` (exists)   | as today; the Details table splits errors per provider (one grouped query)                                          | Models page                |
| `site_budget`                | reuse the site-budget queue: Y past warning (80 %), R past 100 %                                                    | Usage and spend            |
| `connectors`                 | reuse "Connectors failing their check": Y ≥ 1, R all of a Site connector's probes failing > 1 h                     | Connectors page            |
| `egress_proxy` / `mcp_proxy` | `/healthz` over the cluster Service, 2 s: R fails (in addition to replicas)                                         | Deployment events          |
| `embeddings`                 | when an embedding model is set: last embed call outcome (existing memory code): Y failures in last hour             | Settings → embedding model |
| `mail`                       | last outbox send result: Y ≥ 1 failure in 1 h, R last 5 sends failed; no SMTP configured: unknown                   | SMTP chart values          |
| `audit_forwarding`           | when configured: forwarder lag: Y > 15 min, R > 2 h or last export failed                                           | Audit forwarding page      |
| `scheduler`                  | due schedules not started: Y oldest overdue > 5 min, R > 30 min                                                     | Scheduler Deployment       |
| `workspace_sync`             | pending sync jobs: Y oldest > 15 min, R > 2 h                                                                       | Guide: workspace sync      |
| `background_jobs`            | per job in the new `system_job_runs` record (section 5.4): Y no success in 2× interval, R 3× or 3 failures in a row | Server log, by job name    |
| `team_reconcile` (exists)    | as today                                                                                                            | —                          |
| `metrics_scrape`             | P: `up{job=~"kaiju.*"}`: Y any target down; no Prometheus: unknown ("not configured")                               | Monitoring guide           |

### 4.5 Security

| id            | Green / Yellow / Red                                                                                             | What to do           |
| ------------- | ---------------------------------------------------------------------------------------------------------------- | -------------------- |
| `tls_expiry`  | TLS handshake to `publicUrl` (and SSO/SCIM endpoints once KOBE-626/631 ship): Y < 21 days, R < 7 days or invalid | cert-manager / renew |
| `clock_skew`  | P: `node_timex_offset_seconds`: Y > 0.5 s, R > 5 s; without P: unknown                                           | Guide: NTP           |
| `break_glass` | active Site break-glass grants: Y ≥ 1 (informational, never red)                                                 | Break-glass page     |
| `sso`         | after KOBE-626/631: OIDC discovery fetch fails: R; SCIM last sync > 24 h: Y                                      | Single sign-on page  |

## 5. Engine, sources, refresh and cost

### 5.1 Engine

- `SystemCheckDef` gains `card`, `intervalMs` (fast 60 s, slow 10 min), `href`, `docs` (guide
  anchor) and `threshold` (text for the row); results gain `value` (measured, short) and
  optionally `details` (structured rows for the Details tables). Existing checks keep their ids.
- **One runner per install:** a server replica takes `pg_try_advisory_lock(<health key>)` and runs
  the loop; it writes the latest results to `system_health_latest` (one row per check: status,
  label, value, checked_at, reason) and **only status changes** to `system_health_transitions`.
  Other replicas and the page read the table. Both are Site tables (no `team_id`, no team data;
  site admins only through the app; the app role gets SELECT/INSERT/UPDATE/DELETE).
- Timeout per check stays 3 s (10 s for slow checks); one stuck source cannot hang the page.
- The home tile keeps calling `runSystemChecks` today; it switches to reading
  `system_health_latest` (same data, no extra load).

### 5.2 Prometheus as an optional source

`systemHealth.prometheus.url` (Helm value; empty by default) plus optional bearer token Secret.
The server sends only fixed PromQL queries from code (instant queries, 5 s timeout), never a query
from the browser. The chart adds a NetworkPolicy egress rule to the given namespace/pod selector
when set. Unset or unreachable: the P rows say unknown ("Prometheus not configured" / "Prometheus
not reachable"), with fallbacks named in section 4.

### 5.3 Refresh and load

- Fast checks every 60 s, slow every 10 min; page polls `/api/admin/site/health` every 30 s while
  visible (pauses in a background tab, as the home page does).
- **Refresh** re-runs fast checks now: once per 30 s per Site, a second click inside it returns
  the latest result; slow checks re-run at most every 2 min on Refresh.
- Kubernetes per fast cycle: 1 Node list (shared with KOBE-851's cache), 1 Deployment list, 1 pod
  list in the release ns, 1 cluster-wide pod list filtered by label for sandbox pods and
  allocation (or N per-team lists when the cluster-wide grant is declined), 1 warm-pool list,
  1 events list per team ns every 10 min. About 5 + N/10 calls a minute.
- Postgres per fast cycle: about 8 single-row queries, all on indexes or catalog views (each
  checked with EXPLAIN in a db test, as KOBE-852 did); `pg_database_size` in the slow cycle only.
- Transitions are tiny; retained 30 days by the nightly retention pass.

### 5.4 Background job record

New Site table `system_job_runs` (`job` text PK, `interval_s`, `last_started_at`,
`last_succeeded_at`, `last_failed_at`, `failures_in_row`, `last_error_class` — a fixed class,
never an error message). Written by a small `recordJobRun()` beside the existing
`kaijuMetrics.jobRuns` increment: retention sweeps (table sweeps, file versions, memory), team
reconcile, connector refresh, PII sweeper, audit anchor, audit forwarder, usage roll-ups.

## 6. Data sources and permissions

### 6.1 Kubernetes (chart RBAC, read-only, least privilege)

| Need                                                 | Grant                                                                                                    | New? |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ---- |
| Nodes, conditions, images, allocatable               | `nodes` get/list (exists)                                                                                | no   |
| Kaiju Deployments                                    | release-ns Role `deployments` list (exists)                                                              | no   |
| Kaiju pods, restarts, image tags                     | release-ns Role `pods` list                                                                              | yes  |
| Sandbox pods, Evicted events                         | per-team `pods` list, `events` list (exist)                                                              | no   |
| Node allocation (sum of requests on every node)      | ClusterRole `pods` list (cluster-wide) — decision D3                                                     | yes  |
| Warm pools                                           | per-team `sandboxwarmpools` get/list (adds read to existing create/patch)                                | yes  |
| Team PVC phase                                       | per-team `persistentvolumeclaims` list                                                                   | yes  |
| Longhorn volumes (optional)                          | Role in the Longhorn namespace: `longhorn.io` `volumes` list — only when `systemHealth.longhorn.enabled` | yes  |
| CNPG cluster and backups (when `postgres.mode=cnpg`) | Role in the Postgres ns: `postgresql.cnpg.io` `clusters` get, `backups` list                             | yes  |
| Disk %, volume usage, clock skew                     | from Prometheus, **not** `nodes/proxy` (decision D1)                                                     | no   |

Never granted: `secrets` read beyond what exists, `nodes/proxy`, `pods/exec`, any write verb,
cluster-admin. Each rule sits behind its value and carries a comment naming KOBE-637; chart tests
render with and without each value and assert the exact rules.

### 6.2 Postgres

Connections count, database size, migrations and catalog queries work as the app role.
`pg_long_tx` needs other sessions' `xact_start`/`state`, visible only with `pg_read_all_stats`
(decision D4). Without it the row is unknown ("needs pg_read_all_stats"); the install guide shows
the one `GRANT` for external Postgres, and the CNPG manifest adds it to the managed role.

### 6.3 Unavailable sources

A missing grant, absent CRD, unset Prometheus, timeout or error makes the row **unknown** with a
reason sentence from a fixed list (never the raw error, which may hold internal addresses). The
server log keeps the full error at `warn`, at most once per check per 10 min.

## 7. Notifications

There is no Site-level bell today (`notifications` is a team table). Proposal _(default)_:

- **In-app:** a new "Needs your attention" queue, **System health problems** (count of red rows,
  age of the oldest), linking to the page. No new bell.
- **Email** (Site setting **Email site admins about system health**, off by default, per ac-8):
  on a change to red that holds for 2 consecutive runs (debounce), one email to each site admin,
  through the existing mail outbox with retries (like `site_break_glass_notifications`). At most
  one email per check per 6 h; several checks turning red in the same cycle go in one email.
  Optional "back to OK" email when a check that emailed turns green (same setting).
  Yellow never emails _(default)_.
- **Quiet hours:** none in v1 _(default)_; red is red. See D6.
- Email bodies hold the check name, status and the page link only: no values, hosts or reasons.

## 8. Security

- `site.health.view` (admin) for the page, its API, the tile and the admin MCP tool; everyone
  else gets 404 from the route and sees no tile. Workspace admins see nothing new.
- Output never holds secrets, credentials, connection strings, tokens, bucket keys or other teams'
  data; it names Workspaces only where a row needs it (sandbox pods) and site admins can see
  Workspaces already. Node names and image tags are shown to site admins only.
- Not audited: viewing and Refresh (reads, rate limited). Audited: changing the notification
  setting (Site settings event, as other settings).
- The probe object in S3 holds no data and is deleted after each probe.
- **Public repo rule:** this spec, tests, fixtures and guide pages use placeholder names
  (`node-a`, `kaiju.example.test`); no real hostnames, IPs, bucket names or cluster details.

## 9. Docs

- New guide page `docs/guide/admin/system-health.md`: the page, every check (table: what it
  means, Warning/Problem rules, what to do), Unknown and its reasons, notifications, Refresh.
  Every row's `docs` link points to an anchor there.
- `docs/guide/admin/site-admin.md`: Health and usage tile now links to the page; System list
  gains **System health**; "Needs your attention" table gains the new card.
- Install guide: `systemHealth.*` values (Prometheus URL, Longhorn, thresholds), the RBAC it adds,
  the `pg_read_all_stats` grant. `metrics.md` links to it.
- `docs/guide/reference/troubleshooting.md`: links from symptoms to checks.
- Admin MCP (KOBE-618..624): a read tool `kaiju_site_system_health` (site tools, **Docs and admin
  tools** mode, `site.health.view`, counts against admin reads) returning each check's id, card,
  status, label, value and checked_at; listed in `admin-from-a-conversation.md`. No Refresh tool.

## 10. Open decisions for Chris

- **D1 Node disk %:** where does the 80/90 % number come from? (a) Prometheus `node_exporter`
  when configured, else DiskPressure only; (b) grant `nodes/proxy` get for kubelet stats (broad:
  it reaches the whole kubelet API); (c) a Kaiju node DaemonSet that reports `statfs`.
  **Recommend (a).**
- **D2 Card layout:** (a) five cards as in the ticket (sandboxes under Compute, models and jobs
  under Services); (b) seven cards (add Sandboxes, Models). **Recommend (a).**
- **D3 Node allocation:** (a) grant cluster-wide `pods` list (read-only, includes other apps'
  pod specs); (b) skip the allocation row; (c) compute from Kaiju's own pods only (partial).
  **Recommend (a)**, behind `systemHealth.clusterPods` (default on).
- **D4 Long transactions:** (a) grant `pg_read_all_stats` to the app role (CNPG automatic,
  external documented); (b) count only Kaiju's own role's sessions; (c) drop the row.
  **Recommend (a).**
- **D5 Email:** (a) red only, debounced, 6 h per check, off by default; (b) red and yellow;
  (c) in-app card only, no email in v1. **Recommend (a).**
- **D6 Quiet hours:** (a) none in v1; (b) a Site quiet-hours window that holds emails until it
  ends. **Recommend (a).**
- **D7 Threshold overrides:** (a) Helm values only; (b) also editable in the console (audited).
  **Recommend (a).**
- **D8 History:** (a) 24 h strip from status transitions, kept 30 days; (b) no history in v1.
  **Recommend (a).**

## 11. Build order (one PR each)

**SH-1 Checks engine, record tables and RBAC**

- ac-1 `SystemCheckDef` gains card, interval, href, docs, threshold, value; existing five checks
  keep ids and labels; `thresholds.ts` with Helm override (zod-validated JSON env; invalid fails
  startup).
- ac-2 advisory-lock runner writes `system_health_latest` and `system_health_transitions`
  (migration, Site tables, retention 30 days); a second replica does not run checks (db test).
- ac-3 `system_job_runs` + `recordJobRun()` wired into every job listed in 5.4; `background_jobs`
  check with fixtures for green/yellow/red/unknown.
- ac-4 chart: the new RBAC rules of 6.1 behind their values, Prometheus egress rule and
  `systemHealth.*` values in the schema; chart tests assert exact verbs/resources, no write verbs,
  no `nodes/proxy`.
- ac-5 `site.health.view` permission; home tile reads `system_health_latest` under it.

**SH-2 Compute and storage checks**

- ac-1 `node_allocation`, `restarts`, `versions`, `isolation`, `node_images`, `sandbox_pods`,
  `sandbox_wakes`, `warm_pool` with unit tests per status from fake Kubernetes objects.
- ac-2 Prometheus client (fixed queries, timeout) and `node_disk`, `workspace_volumes`,
  `clock_skew`, `metrics_scrape`; unknown with reason when unset/unreachable; DiskPressure
  fallback.
- ac-3 `volume_loss`, `longhorn` (CRD absent → unknown), `object_store` probe (slow cycle),
  `sandbox_evictions`.

**SH-3 Database, services and security checks**

- ac-1 `pg_connections`, `pg_size`, `pg_long_tx`, `migrations`, `pg_replication`, `backup_age`,
  `audit_chain`; db tests (including without `pg_read_all_stats` → unknown) and EXPLAIN checks.
- ac-2 `site_budget`, `connectors`, proxies' `/healthz`, `embeddings`, `mail`,
  `audit_forwarding`, `scheduler`, `workspace_sync`, per-provider Details.
- ac-3 `tls_expiry`, `break_glass`; `sso` stubbed unknown until KOBE-626/631.
- ac-4 no output string holds a hostname, IP, URL or raw error (test scans every label/value
  across fixtures).

**SH-4 Page, notifications, admin MCP and docs**

- ac-1 `/admin/site/health`: header, five cards, grouped checklist (red first), Details tables,
  24 h strip, Refresh with its rate limit; status as text and icon; web tests and an axe check.
- ac-2 "System health problems" attention card; email setting (off by default, audited), debounce,
  6 h limit, grouped email, recovery email; db tests for each rule.
- ac-3 `kaiju_site_system_health` admin MCP tool with permission and rate-limit tests.
- ac-4 guide pages of section 9; `SYSTEM_HEALTH_HREF` set.
- ac-5 browser spec on gate1: page loads, every card shows a status, a test-only threshold override
  forces a red row that links to its page.
