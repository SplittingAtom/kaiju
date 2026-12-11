# KOBE-966: Postgres config and sizing for 10 members / 30 concurrent chat sessions

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** in review (phase 1: chart, code, harness, docs); phase 2 (gate1 apply + 30-session
  load test) waits for the coordinator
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

## Phase 2 plan (gate1; not run yet)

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

## Evidence (acceptance criteria -> test or command output)

- ac-1: this ledger + docs/install.md "Postgres connections"; `db-budget.test.ts`,
  `charts/kaiju/tests/db-connections.test.ts`.
- ac-2: chart defaults + `db-connections.test.ts`; gate1 apply pending (phase 2).
- ac-3: harness committed; 30-session run pending (phase 2).
- ac-4: docs/install.md "Postgres sizing", System health; `pg_disk` tests
  (`checks/data/pg-disk.test.ts`, `storage/prometheus.test.ts`, chart `system-health.test.ts`).
