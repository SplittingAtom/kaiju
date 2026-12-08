# KOBE-929: System health SH-2: compute and storage checks

- **Status:** in review (PR #TBD)
- **Branch / worktree:** `kobe-929-system-health` in `../Kaiju-wt929`
- **Depends on:** KOBE-928 (engine, tables, RBAC); spec `docs/specs/system-health.md` (D1–D8)

## Plan

16 checks in `services/server/src/system-health/checks/compute/` and `checks/storage/`, registered
with one import + one spread line in `checks.ts` (`SH2_CHECKS`); thresholds spread into
`thresholds.ts` (`SH2_THRESHOLDS`, `SH2_OVERRIDE_SHAPE`, `SH2_ORDERED`); one optional
`cluster` source on `SystemCheckContext`, built once per server by `checks/compute/wiring.ts`
(`startup/process-jobs.ts`).

## Decisions

- **No import cycle:** the check modules import only types from `checks.ts`; intervals and the
  guide path are repeated in `checks/compute/common.ts` and pinned equal by `sources.test.ts`.
- **Kubernetes reads** (`createKubeHealthReader`): list only, 2 s each, shared for 15 s by the
  checks of one pass; team namespaces from the labelled Namespace list (as the team reconcile);
  Kaiju's release pods = same `app.kubernetes.io/instance`/`name` as the server's own pod
  (`HOSTNAME`), else every pod with a component label. Uses only existing grants (KOBE-928's
  release-pods Role, team-ns pods/events/PVC/warm-pool reads, Nodes, Longhorn Role).
- **Unknown reasons** are fixed sentences (`readFailure`, `PROM_REASON`, probe step texts), never
  an error message; Prometheus labels (instances) never reach a label.
- **Prometheus timeout 2.5 s**, not the spec's 5 s: a fast check has 3 s in all, and a client
  timeout inside it keeps the reason ("Prometheus not reachable") instead of "Couldn't check".
- **Fixed queries** (`PROM_QUERIES`): node_exporter root fs share, kubelet volume stats share
  (filtered in code to team namespaces), `max(abs(node_timex_offset_seconds))`,
  `up{namespace="<release ns>"}` (the ServiceMonitors' job names depend on the release name;
  the namespace is checked as a DNS label before it goes into the query).
- **node_disk without Prometheus** (D1): red when a node reports DiskPressure, else unknown with
  the reason (never green).
- **workspace_volumes:** a team PVC Pending > 10 min is yellow even without Prometheus.
- **restarts:** "in 1 h" is measured between passes from restart-count samples kept by the runner
  (`HealthMemory`); a container first seen counts 1 when it last ended within the hour.
  CrashLoopBackOff is red. **versions:** Kaiju-built images only (`kaiju-*`/`kobe-*`), pods of
  Deployments only; "mixed for 15 min" also from `HealthMemory` (a new runner starts the clock).
- **node_images:** the sandbox image and the server pod's image on every Ready, schedulable node;
  a node listing ≥ 50 images (the kubelet's default cap) is not judged.
- **isolation:** the isolation gate's `status()` (no extra API call); its message is never shown.
- **sandbox_wakes:** count of `sandbox.wake_stalled` audit events with cause `pod_failed` in the
  last hour (Site table, `audit_log_at_idx`): that wake failed the waiting runs `sandbox_failed`.
- **volume_loss:** `sandboxes.volume_lost_since` per Workspace (`scanTeams`, RLS): past
  `sandbox.volumeLoss.graceMinutes` = lost (red), within it = node not answering (yellow).
- **object_store** (slow, 10 min): HEAD bucket, PUT + DELETE of an empty
  `<prefix>kaiju-health/<pod name>`, 3 s per step. **sandbox_evictions** (slow): Evicted events.
- **Cards:** `clock_skew` → security, `metrics_scrape` → services (spec tables), rest compute/storage.
- **Chart:** only `KAIJU_SYSTEM_HEALTH_LONGHORN_NAMESPACE` on the server when
  `systemHealth.longhorn.enabled` (existing values; test in `charts/kaiju/tests/system-health.test.ts`).
  No new RBAC, no new value.

## For SH-4 (KOBE-931) to document

Guide `docs/guide/admin/system-health.md`, one anchor per id (`#node-allocation` …):

| id                  | means                                                        | Warning / Problem (default `systemHealth.thresholds` keys)       |
| ------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------- |
| `node_allocation`   | Kaiju's pods' requests vs node allocatable (partial, D3)     | `requestedShareYellow` 0.85 / `requestedShareRed` 0.95           |
| `restarts`          | Kaiju pods in the release ns                                 | `perHourYellow` 3 / any CrashLoopBackOff                         |
| `versions`          | Kaiju services on one image tag                              | mixed > `mixedMinutes` 15                                        |
| `isolation`         | RuntimeClass runsc/kata* verified                            | — / missing                                                      |
| `node_images`       | sandbox + server image on every ready node                   | missing on a node (nodes at 50 images not judged)                |
| `sandbox_pods`      | Failed or Pending > `pendingMinutes` 10                      | `countYellow` 1 / `countRed` 5 or Pending > `stuckMinutesRed` 60 |
| `sandbox_wakes`     | wakes failed, pod ended (KOBE-636), last hour                | `failuresYellow` 1 / `failuresRed` 5                             |
| `warm_pool`         | team warm pools ready vs desired                             | below / none ready for `belowMinutes` 10                         |
| `node_disk`         | root fs used (Prometheus; else DiskPressure)                 | `usedShareYellow` 0.8 / `usedShareRed` 0.9                       |
| `workspace_volumes` | team PVC used share (Prometheus); Pending > 10 min           | `usedShareYellow` 0.85 / `usedShareRed` 0.95                     |
| `volume_loss`       | KOBE-739 volumes whose node is gone                          | node down / lost past the grace                                  |
| `longhorn`          | Longhorn volume robustness (`systemHealth.longhorn.*`)       | degraded / faulted                                               |
| `object_store`      | S3 probe every 10 min                                        | slower than `slowMs` 5000 / fails                                |
| `sandbox_evictions` | Evicted events in team ns (24 h, as long as events are kept) | `evictionsYellow` 1 / `evictionsRed` 10                          |
| `metrics_scrape`    | `up` of scrape targets in the release ns                     | a target down                                                    |
| `clock_skew`        | largest node clock offset                                    | `offsetSecondsYellow` 0.5 / `offsetSecondsRed` 5                 |

Unknown reasons to list: "Prometheus not configured / not reachable / refused Kaiju's token / gave
no usable answer", "Kaiju has no permission to list …", "… not available in this cluster",
"Longhorn check off (systemHealth.longhorn.enabled)", "Object storage not configured".
Install guide: `systemHealth.prometheus.*` (URL, token Secret, selectors), `systemHealth.longhorn.*`.
No guide change in this PR: nothing a member, admin or agent sees changes until SH-4's page.

## Open questions (for Chris or the coordinator)

- Without Prometheus, Longhorn or S3 these rows stay **unknown**, so the overall status is never
  green on such an install. SH-4: show "not configured" rows apart, or leave them out of the worst?
- `node_images` on a registry-pulled install: a node that never ran a sandbox lacks the image and
  shows yellow. Limit the check to `imagePullPolicy: Never`/local tags?
- Events expire after 1 h by default (kube-apiserver `--event-ttl`), so `sandbox_evictions` sees
  less than 24 h on most clusters.

## Evidence (acceptance criteria → test)

- ac-1: `checks/compute/{nodes,release,sandboxes}.test.ts` (green/yellow/red/unknown per check
  from fake objects); `checks/storage/volumes.db.test.ts` (`sandbox_wakes` on Postgres).
- ac-2: `checks/storage/prometheus.test.ts` (fixed query, token, timeout, fixed reasons),
  `prometheus-checks.test.ts` (each check per status, unset/unreachable → unknown, DiskPressure
  fallback).
- ac-3: `volumes.test.ts` (longhorn incl. CRD absent → unknown, evictions, object_store),
  `object-store.test.ts`, `volumes.db.test.ts` (`volume_loss`); chart env test.
