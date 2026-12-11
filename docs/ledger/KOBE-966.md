# KOBE-966: Postgres config and sizing for 10 members / 30 concurrent chat sessions

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** phase 1 merged (#911, 54ba5ed7); phase 2 done on gate1 2026-12-11 (results below);
  Workspace deletion of load-a / load-b waits for Chris
- **Branch / worktree:** `kobe-966-postgres-sizing` in `../Kaiju-wt966`
- **Related:** KOBE-967 (HA, CNPG 3 instances) reuses the connection budget below

## Connection budget (ac-1) — for KOBE-967 too

Chart defaults, full pools (pools open lazily; an idle gate1 holds 13-18):

| Component     | Per pod                                                                       | Pods | Steady | +1 surge pod |
| ------------- | ----------------------------------------------------------------------------- | ---- | ------ | ------------ |
| server        | 10 query + 4 event-stream + 4 Site facts + 1 LISTEN                           | 2    | 38     | +19          |
| scheduler     | 10 query + 4 Site facts + 1 LISTEN                                            | 1    | 15     | +15          |
| model gateway | 10 query + 2 member-rate + 1 LISTEN                                           | 2    | 26     | +13          |
| egress proxy  | 10 query + 1 LISTEN                                                           | 1    | 11     | +11          |
| **pools**     |                                                                               |      | **90** | **+58**      |
| other         | migrate Job 2, `kaiju backup`/CLI up to 4, superuser_reserved 3, operators ~5 |      | ~14    |              |

Steady 90; worst case (every Deployment surging at once + migrate + backup + reserved) ~162.
`max_connections` 200 leaves ~38. MCP proxy, web and Bifrost hold no Postgres connection.

- The Site facts pool (KOBE-934) was missing from the start-time budget and the chart's peer
  count (fixed here: `SITE_FACTS_POOL_MAX` in `services/server/src/startup/db-budget.ts`; chart
  helper pinned to it by `charts/kaiju/tests/db-connections.test.ts`).
- KOBE-967: the app reaches only the primary (rw Service); standbys must run the same
  `max_connections` (CNPG applies the same parameters to every instance); WAL senders count
  against `max_wal_senders`, not `max_connections`. After a switchover every pool reconnects
  lazily, so the budget is unchanged; size for the same ~160 peak.

## One session's cost (from code; phase 2 replaces with measurements)

- Send: a few short transactions (run + first events, thread, memory recall rows).
- Streaming: one append transaction per sandbox-frame batch, `batchWindowMs` 75 ms
  (`sandbox-wire/constants.ts`), so at most ~13/s per streaming run: `runs` cursor update,
  `run_events` insert, `thread_entries` on message end, one NOTIFY (`sandbox-wire/ingest.ts`).
- Watching: one stream-pool read per NOTIFY per pod holding a watcher (deduped per run).
- Model call (gateway): budget reservation + member-rate check (rate pool, 2 s acquire/statement
  timeouts, fails closed with 503) + `run_usage` rows.
- gate1 history (1742 runs): per run ~81 `run_events` inserts, ~164 `runs` updates (cursor),
  ~11 `thread_entries`, ~6 `run_usage`; ~80 KB stored per run. Idle background ~15-30 tx/s.
- 30 sessions, about half streaming: a few hundred short transactions/s; at ~5 ms each that is a
  handful of busy connections across both server pods, so the pools are not the bottleneck.

## Decisions

- Pool sizes unchanged (10/4/4/2): no starvation path at 30 sessions; the event stream holds no
  connection while waiting.
- Tier settings as CNPG chart defaults (`postgres.cnpg.parameters`, merged under user keys, null
  drops a key) + new `postgres.cnpg.resources` (1-2 CPU, 2Gi Guaranteed memory). Storage default
  stays 10Gi (raising it would resize existing clusters on upgrade); docs recommend 20Gi.
- Autovacuum tuned globally (scale factors 0.05/0.05/0.02) rather than per-table storage params:
  no migration, and the hot tables are small.
- New System health row `pg_disk` (Prometheus kubelet volume stats; CNPG claims found from the
  cluster name, external Postgres via `systemHealth.postgresVolume`), 75 % / 85 %.
  `pg_connections` thresholds kept (75 % / 90 % = 150 / 180 at max 200: above the 90 steady).
- Load harness `e2e/load-chat.sh` + `e2e/load/client.mjs`: real path with the fake LLM from the
  model-gateway image as a keyless OpenAI-compatible provider (no paid tokens); runs in a server
  pod; client on stdin, config as base64 argv (works through an ssh-wrapped KUBECTL).

## Docs

`docs/install.md` (Postgres connections table, new Postgres sizing section, System health
`postgresVolume`, upgrade note); guide `docs/guide/admin/system-health.md` (PG disk). No member or
agent-facing change.

## Phase 2 plan (gate1; run 2026-12-11, see results)

gate1 runs an external Postgres (Deployment `pg`, Recreate, kobe-gate1-deps, PVC `pg-data` 5Gi
Longhorn, no resources, all settings at defaults: max_connections 100, shared_buffers 128MB).

1. Backup: `pg_dump` in the pod, `kubectl cp` out, check `\unrestrict`; keep it (never delete).
2. Save the current settings before any change: `postgresql.auto.conf` (copied out of the pod)
   and `SELECT name, setting, unit, source FROM pg_settings WHERE source <> 'default'`; save
   `kubectl get deploy pg -o yaml`. Rollback restores exactly these, never `ALTER SYSTEM RESET ALL`.
3. Grow `pg-data` 5Gi -> 10Gi (required: max_wal_size 2GB). First check that Longhorn can expand
   on the pg node (volume healthy, StorageClass `allowVolumeExpansion: true`); patch the PVC and
   wait for the filesystem to show 10Gi. If the iSCSI resize fails ("cannot open
   /host/proc/<pid>/ns/mnt"), restart that node's Longhorn instance-manager pod after the backup
   (CLAUDE.local.md, 2026-10-22) and retry.
4. `ALTER SYSTEM SET` the tier settings (incl. `autovacuum_work_mem` 64MB).
5. Patch the Deployment resources (requests 1 CPU / 2Gi, limits 2 CPU / 2Gi); one restart
   (Recreate, ~30 s outage; pools reconnect) applies 4 and 5.
6. Helm (after this PR is deployed): `helm get values -o yaml > v.yaml`, keep `v.yaml.bak`, add
   `systemHealth.postgresVolume {kobe-gate1-deps, pg-data}`, optionally
   `systemHealth.prometheus.url` (kube-prometheus-stack in `monitoring`), and Bifrost
   `extraEgress` to namespace `kaiju-load-llm` port 8080; `--reset-values -f v.yaml`.
7. Load test: `KAIJU_LOAD_CONTEXT=default KUBECTL=<ssh wrapper> e2e/load-chat.sh` (10 x 3,
   300 s); members' password generated into `~/.kaiju-load/` (mode 600), never printed. The run
   aborts unless every answer is the stub's canned text.
8. Cleanup (full): `KAIJU_LOAD_STEPS=cleanup e2e/load-chat.sh` deactivates the 10 load members,
   deletes alias and provider `load-stub`, requests deletion of Workspaces load-a and load-b (a
   second Site admin approves in the console; their sandboxes, claims and workspace volumes go
   with the Workspace deletion; check the `kaiju-team-load-*` namespaces and Longhorn volumes are
   gone), and deletes namespace `kaiju-load-llm`. Then remove the Bifrost extraEgress rule:
   `helm get values -o yaml`, drop the rule, `--reset-values -f`.
9. Rollback: restore the saved `postgresql.auto.conf` (or `ALTER SYSTEM SET`/`RESET` each changed
   name back to its saved value) + restart; apply the saved Deployment; `helm upgrade -f
v.yaml.bak --reset-values`. The PVC stays at 10Gi (volumes cannot shrink).

## Phase 2 results (gate1, 2026-12-11, main 03170a1e37cb)

Backups (never delete): the gate1 host, folder `backups-kobe-966-20261211T073333Z` beside the gate1 values (`kobe.sql`
plain dump, `\unrestrict` checked; `globals.sql`; `postgresql.auto.conf` (empty before);
`non-default-settings.txt`; `pg-deploy.yaml`; `pg-data-pvc.yaml`; `v.yaml.bak`, `v-cleanup.yaml`).

Changes on gate1:

- `pg-data` 5Gi -> 10Gi. The online resize failed with the stale-nsenter iSCSI error; pg was
  stopped and the pg node's Longhorn instance-manager restarted (07:39 UTC). Side effect: every
  volume with an engine or replica on that node went degraded and rebuilt (healthy again by
  ~08:03); another app's database pod was recreated and came back. Kaiju was down ~4 min (07:37-07:41).
- `ALTER SYSTEM` tier settings (as the chart defaults, incl. autovacuum_work_mem 64MB) and pg
  Deployment resources 1-2 CPU / 2Gi: one restart. All services reconnected (LISTEN connections
  back, both server pods' /healthz 200).
- Helm rev 73 added the Bifrost egress rule for the stub; rev 74 removed it (values equal to
  `v.yaml.bak` again). `systemHealth.postgresVolume` NOT set: gate1's chart predates #911 (the key
  is unknown to its schema); set `{namespace: kobe-gate1-deps, claim: pg-data}` at the next deploy.

Load test (`e2e/load-chat.sh`, 10 members x 3 sessions, 300 s, 40-line stub answers, ~3 s think):

| Run (volume)      | Turns | Errors | send p95 | first event p95 | first text p95 | turn p95 | list/thread read p95 | Peak conns | Lock waits (peak / samples) | tx/s avg |
| ----------------- | ----- | ------ | -------- | --------------- | -------------- | -------- | -------------------- | ---------- | --------------------------- | -------- |
| 1 (degraded, 2/3) | 815   | 0      | 486 ms   | 600 ms          | 8.0 s          | 10.7 s   | 79 / 86 ms           | 52 / 200   | 16 / 85 of 309              | 779      |
| 2 (healthy)       | 781   | 0      | 1192 ms  | 1368 ms         | 9.1 s          | 11.6 s   | 197 / 205 ms         | 58 / 200   | 17 / 164 of 309             | 692      |

All turns completed, every answer was the stub's, 0 deadlocks, 0 rollbacks, 0 temp files. Peak
by pool (run 2): server 20, gateway 13, event-stream 8, site-facts 5, gateway-rate 4. pg pod
~0.8 CPU, ~540 MiB. WAL ~110 KB/s; database 196 -> 223 MB.

**First bottleneck: commit latency x the global NOTIFY lock.** Nearly all lock waits are on
`AccessExclusiveLock on object 0 of class 1262` (the notify queue lock every NOTIFYing
transaction holds through its commit's WAL flush): run 2 logged 137 waits over 1 s (max 2.1 s) and
155 `commit` statements over 1 s. Every event append NOTIFYs, so these commits serialize on
fdatasync of the Longhorn volume (`pg_test_fsync`: ~3.5 ms fdatasync idle, ~290/s at best). This,
not connections or CPU, sets send/first-event p95. Not fixed here (a design choice: e.g. NOTIFY
from fewer transactions or after commit, `synchronous_commit` per append with resend-safe acks,
or faster/local WAL storage) -> follow-up ticket. KOBE-967: synchronous replication would add
the standby round trip to every NOTIFYing commit; measure it before turning it on.

Waiting for Chris: approve the deletion of Workspaces **load-a** and **load-b** (requested
08:11 UTC; Site console -> Workspaces; their sandboxes, claims and volumes go with them). The 10
`load-*@load.test` members are deactivated; stub provider/alias and namespace removed.

## Evidence (acceptance criteria -> test or command output)

- ac-1: this ledger + docs/install.md "Postgres connections"; `db-budget.test.ts`,
  `charts/kaiju/tests/db-connections.test.ts`.
- ac-2: chart defaults + `db-connections.test.ts`; applied on gate1 2026-12-11 (results above).
- ac-3: two 30-session runs, 0 errors, peak 58 of 200 connections; p95s in the table above.
- ac-4: docs/install.md "Postgres sizing", System health; `pg_disk` tests
  (`checks/data/pg-disk.test.ts`, `storage/prometheus.test.ts`, chart `system-health.test.ts`).
