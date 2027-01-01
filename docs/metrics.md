# Metrics (Prometheus)

Every Kaiju service serves Prometheus metrics at `/metrics` on a port of its own (KOBE-854): the
server, the scheduler, the MCP proxy, the egress proxy, the model gateway shim and the web. Metrics
are counted in memory by the OpenTelemetry metrics SDK and exposed by its Prometheus exporter
(`packages/telemetry/src/metrics`); nothing is pushed anywhere. Traces stay as they are
([tracing.md](tracing.md)).

The Site console's System health page reads a Prometheus the other way round, with fixed queries
of its own (node disk, volumes, clocks, scrape targets): see the install guide's
[System health](install.md#system-health) section (`systemHealth.prometheus`).

## Where the endpoint is, and who may reach it

| Setting                             | Default | What it does                                                                                                          |
| ----------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------- |
| `metrics.enabled`                   | `true`  | Each pod listens on `metrics.port` (container port and Service port `metrics`).                                       |
| `metrics.port`                      | `9464`  | Never the Service's `http` port, which is the only port the ingress routes. 8080–8083 are refused.                    |
| `metrics.scraper.namespaceSelector` | `{}`    | matchLabels of the namespace your Prometheus runs in.                                                                 |
| `metrics.scraper.podSelector`       | `{}`    | matchLabels of the Prometheus pods (alone: pods in Kaiju's namespace).                                                |
| `metrics.bearerTokenSecret`         | `""`    | Existing Secret with key `token` (at least 16 characters): scrapes must send `Authorization: Bearer <token>`.         |
| `metrics.teamLabel`                 | `false` | Adds the opaque team id as `team` on run and token counters (see [Cardinality](#cardinality-rules)).                  |
| `metrics.podAnnotations`            | `false` | `prometheus.io/scrape`, `/port` and `/path` pod annotations.                                                          |
| `metrics.serviceMonitor.enabled`    | `false` | A `monitoring.coreos.com/v1` ServiceMonitor (Prometheus Operator CRDs needed); `interval`, `scrapeTimeout`, `labels`. |
| `metrics.grafanaDashboard.enabled`  | `false` | The starter dashboard as a ConfigMap labelled `grafana_dashboard: "1"` for Grafana's sidecar (`namespace`, `labels`). |
| `metrics.bifrost.enabled`           | `false` | Lets the scraper read Bifrost's own `/metrics` ([below](#bifrost)).                                                   |
| `metrics.cnpg.enabled`              | `false` | Lets the scraper read CloudNativePG's exporter (port 9187) on the bundled Postgres ([below](#cloudnativepg)).         |

**Default deny.** The NetworkPolicy `<release>-metrics` selects every metrics-serving pod and admits
`metrics.port` only from the configured scraper. With no scraper selector it admits nobody (the
endpoints exist but nothing can reach them). Every other policy on those pods names its own ports,
so nothing else opens the metrics port. A namespace selector never matches a team namespace: the
chart adds `kobe.splittingatom.io/team-namespace DoesNotExist` to it whatever you set, so sandboxes
can never scrape (chart test `charts/kaiju/tests/metrics.test.ts`). The ServiceMonitor, pod
annotations and Bifrost scraping refuse to render without a scraper selector, since the policy
would silently drop every scrape. Always set a pod selector too: a namespace selector alone admits
every pod in that namespace, and when it names Kaiju's own namespace that includes the proxies and
the model gateway, which sandboxes can drive (the chart refuses that combination). `kubectl port-forward` is not subject to NetworkPolicy.

The listener answers `GET /metrics` only (404 elsewhere, 405 for other methods, 401 without the
token when one is set). The web serves the build info gauge only: it holds no domain state, and its
requests reach the server's API, which counts them.

## Scrape setup

### With the Prometheus Operator (kube-prometheus-stack)

```yaml
metrics:
  scraper:
    namespaceSelector: { kubernetes.io/metadata.name: monitoring }
    podSelector: { app.kubernetes.io/name: prometheus }
  serviceMonitor:
    enabled: true
    labels: { release: kube-prometheus-stack } # whatever your Prometheus selects ServiceMonitors by
  grafanaDashboard:
    enabled: true
    namespace: monitoring # where Grafana's dashboard sidecar looks
```

With a token, create the Secret in Kaiju's namespace first
(`kubectl -n kaiju create secret generic kaiju-metrics-token --from-literal=token=$(openssl rand -hex 24)`)
and set `metrics.bearerTokenSecret: kaiju-metrics-token`; the ServiceMonitor then sends it. Create
it with `--from-literal` (or `printf`, no trailing newline): the services trim the token but
Prometheus sends the Secret's bytes as they are, so a trailing newline makes every scrape 401.

### Without the Operator

Either set `metrics.podAnnotations: true` and use the usual `kubernetes-pods` job, or add a job
that discovers the Services' `metrics` port:

```yaml
- job_name: kaiju
  kubernetes_sd_configs: [{ role: endpoints, namespaces: { names: [kaiju] } }]
  relabel_configs:
    - source_labels: [__meta_kubernetes_endpoint_port_name]
      regex: metrics
      action: keep
    - source_labels: [__meta_kubernetes_service_label_app_kubernetes_io_component]
      target_label: job
      replacement: kaiju-$1
    - source_labels: [__meta_kubernetes_namespace]
      target_label: namespace
    - source_labels: [__meta_kubernetes_pod_name]
      target_label: pod # the alert rules select by namespace and pod
  # authorization: { credentials_file: /etc/prometheus/kaiju-token } # with bearerTokenSecret
```

The scraper selector is needed either way.

### Bifrost

Bifrost (the model gateway behind Kaiju's shim) has its own Prometheus endpoint: `/metrics` on its
API port 8080 (provider-level latency, token and cost counters, `bifrost_*`). Kaiju does not
re-implement them. `metrics.bifrost.enabled: true` admits the scraper to Bifrost's port 8080 and,
with `serviceMonitor.enabled`, adds a second ServiceMonitor (port `http`, path `/metrics`).
Trade-off: that port also serves Bifrost's inference and admin API, so the scraper's pods can then
reach those too (inference still needs a member's virtual key). Leave it off unless you want those
numbers; Kaiju's own `kaiju_model_*` metrics come from the shim either way.

**Not verified yet:** Kaiju runs Bifrost with its admin login on (governance auth), and its open
source build may protect `/metrics` behind that login (Basic auth only). The ServiceMonitor sends no
credentials, so the scrape may get 401. Check with a one-off scrape before relying on it; if it is
protected, Kaiju cannot hand Bifrost's admin password to the scraper, and the shim's metrics are
the supported source.

### CloudNativePG

With `postgres.mode=cnpg`, every Postgres instance runs CloudNativePG's exporter on port 9187
(`cnpg_*`: replication, WAL, backups, connections; the operator's default queries).
`metrics.cnpg.enabled: true` admits the scraper to that port (NetworkPolicy `<release>-pg-metrics`;
Postgres' own port stays closed to it) and, with `serviceMonitor.enabled`, adds a PodMonitor
`<release>-pg` (port `metrics`, same interval and labels). The replication alerts need it.

## Metric reference

Every service also has `kaiju_build_info`. Prometheus adds `job`, `namespace`, `pod` and `instance`
(the Operator also `service` and `endpoint`); Kaiju never uses those names itself, so its own labels
are `component` (not `service`) and `task` (not `job`).
Counters only appear once they have counted something.

| Metric                                            | Type      | Labels                                                                                          | Served by                        | Moves when                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------- | --------- | ----------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kaiju_build_info`                                | gauge     | component, version, build_sha, build_date, build_number                                         | all                              | always 1 (from `KAIJU_BUILD_*`; `unknown` in dev builds; `build_number` is `MMDDYY-n` or `none`)                                                                                                                                                                                           |
| `kaiju_http_requests_total`                       | counter   | method, route, status                                                                           | server, scheduler, mcp-proxy, gw | a request is answered; `route` is the matched template (`unmatched` otherwise), never the path                                                                                                                                                                                             |
| `kaiju_http_request_duration_seconds`             | histogram | method, route                                                                                   | server, scheduler, mcp-proxy, gw | same; to the response headers for streams                                                                                                                                                                                                                                                  |
| `kaiju_send_step_duration_seconds`                | histogram | step (closed enum, below)                                                                       | server                           | a member sends a message (`POST /v1/threads/:id/messages`, KOBE-1085): each step's time, so the route's latency splits into where it goes                                                                                                                                                  |
| `kaiju_web_vital_seconds`                         | histogram | metric (`TTFB` \| `FCP` \| `LCP` \| `INP`), route (web page pattern, below)                     | server                           | a signed-in browser reports a field web vital to `POST /v1/telemetry/web-vitals` (KOBE-1082); the value in seconds                                                                                                                                                                         |
| `kaiju_web_vital_cls_ratio`                       | histogram | route (web page pattern, below)                                                                 | server                           | same, for cumulative layout shift (a unitless score; 0.1 is good, over 0.25 poor)                                                                                                                                                                                                          |
| `kaiju_web_request_failures_total`                | counter   | kind (`network` \| `recovered`), method, route (API area: `/v1/<area>`, `/api/auth` or `other`) | server                           | a signed-in browser reports a request to Kaiju that got no HTTP answer (KOBE-1155): `network` after its one retry (the member saw "Kaiju is unreachable"), `recovered` when the retry answered; each is also logged by the server (warn / info) with the folded API route and page         |
| `kaiju_runs_started_total`                        | counter   | kind (`user` \| `schedule`), [team]                                                             | server, scheduler                | a message run goes from queued to running (notebook cells, compactions and branch summaries are not counted, here or below)                                                                                                                                                                |
| `kaiju_runs_finished_total`                       | counter   | outcome (final run status), [team]                                                              | server, scheduler                | a run reaches `completed`, `failed`, `interrupted`, `cancelled` or `budget_stopped`                                                                                                                                                                                                        |
| `kaiju_run_duration_seconds`                      | histogram | outcome                                                                                         | server, scheduler                | same; from `started_at` to `ended_at`                                                                                                                                                                                                                                                      |
| `kaiju_tool_calls_total`                          | counter   | kind (`pi` \| `kaiju` \| `mcp` \| `unknown`), outcome                                           | server                           | the server decides a sandbox tool call: `allowed`, `denied`, `approved`, `rejected` (a member was asked), `error`                                                                                                                                                                          |
| `kaiju_approvals_requested_total`                 | counter   | –                                                                                               | server                           | a member is asked to approve                                                                                                                                                                                                                                                               |
| `kaiju_approvals_answered_total`                  | counter   | outcome (`approved` \| `denied`)                                                                | server                           | the asking replica sees the answer                                                                                                                                                                                                                                                         |
| `kaiju_approvals_expired_total`                   | counter   | –                                                                                               | server                           | an approval expires unanswered (TTL, run end, lost connection)                                                                                                                                                                                                                             |
| `kaiju_approval_wait_seconds`                     | histogram | outcome (`approved` \| `denied` \| `expired`)                                                   | server                           | same; from asking to the decision                                                                                                                                                                                                                                                          |
| `kaiju_agent_questions_total`                     | counter   | status (`answered` \| `skipped` \| `replied` \| `timed_out` \| `declined` \| `cancelled`)       | server                           | an agent question (`ask_user`, KOBE-1169) ends: the member answered, skipped or replied, it timed out, Kaiju declined it, or the run ended                                                                                                                                                 |
| `kaiju_agent_question_wait_seconds`               | histogram | status (as above, never `declined`)                                                             | server                           | same; from the card to its end                                                                                                                                                                                                                                                             |
| `kaiju_approvals_waiting`                         | gauge     | –                                                                                               | scheduler                        | every 60 s: pending approvals over all teams                                                                                                                                                                                                                                               |
| `kaiju_sandbox_wakes_total`                       | counter   | outcome (`ok` \| `failed`)                                                                      | server                           | a sandbox is resumed from hibernation (ensuring a running one is not a wake)                                                                                                                                                                                                               |
| `kaiju_sandbox_wake_duration_seconds`             | histogram | –                                                                                               | server                           | a wake finishes: from the request to a ready sandbox                                                                                                                                                                                                                                       |
| `kaiju_sandbox_hibernations_total`                | counter   | reason (`idle` \| `operator`)                                                                   | server                           | a sandbox is hibernated                                                                                                                                                                                                                                                                    |
| `kaiju_sandboxes_awake`                           | gauge     | –                                                                                               | scheduler                        | every 60 s: running sandboxes over all teams                                                                                                                                                                                                                                               |
| `kaiju_team_reconcile_runs_total`                 | counter   | outcome (`ok` \| `failed`)                                                                      | server                           | a team namespace reconcile pass ends (`failed`: at least one team failed)                                                                                                                                                                                                                  |
| `kaiju_team_reconcile_failures_total`             | counter   | –                                                                                               | server                           | same; by the number of teams that failed                                                                                                                                                                                                                                                   |
| `kaiju_team_reconcile_generation_skips_total`     | counter   | `kind` (reconcile, setup)                                                                       | server, scheduler                | team namespaces a process left alone because its config generation is not the chart's current one: a pod of the previous release during a rolling upgrade or rollback (KOBE-1166). Rises during a rollout; one that keeps rising after it means a pod runs a config Helm no longer applies |
| `kaiju_workspace_deletion_rows_total`             | counter   | phase (the deletion step)                                                                       | server                           | the workspace deletion job's batch deletes rows (`freeze`, `memberships`, `files`, `threads`, `projects`, `semantic-memory`, `agents-skills`, `schedules-notifications`, `scratchspace`, `usage-budgets`, `settings`, `object-storage`: rows of the release queue)                         |
| `kaiju_workspace_deletion_batch_duration_seconds` | histogram | phase                                                                                           | server                           | same; one batch (one short transaction)                                                                                                                                                                                                                                                    |
| `kaiju_workspace_deletion_objects_total`          | counter   | outcome (`deleted` \| `kept`)                                                                   | server                           | the object storage step deletes objects under the workspace's two prefixes, or leaves ones that rows still reference (`kept`, counted once when the sweep ends)                                                                                                                            |
| `kaiju_workspace_deletion_halted`                 | gauge     | reason (`legal_hold` \| `failed`)                                                               | server                           | every pass of the job's leader: deletions halted by a legal hold or by 10 failures in a row (the deletion's `GET` shows why: `progress.lastError`, KOBE-1107); replicas that do not lead report 0, so query it with `max()`, not `sum()`                                                   |
| `kaiju_workspace_deletions`                       | gauge     | state                                                                                           | server                           | every pass of the job's leader: Workspaces per deletion state (KOBE-797): `requested` (active, a request awaits approval), `pending_deletion`, `deleting`, `deleted` (tombstones); 0 on non-leaders and while paused; query it with `max()`                                                |
| `kaiju_workspace_deletion_namespaces_stuck`       | gauge     | (none)                                                                                          | server                           | every pass of the job's leader: Workspace namespaces still Terminating 30 minutes after the deletion's Kubernetes step deleted them (KOBE-795; the job waits and never removes finalizers, see the install guide); query it with `max()`                                                   |
| `kaiju_model_calls_total`                         | counter   | provider, model, outcome                                                                        | model gateway                    | a model call through the shim ends: `ok`, `refused`, `rate_limited`, `budget`, `upstream_error`, `aborted`                                                                                                                                                                                 |
| `kaiju_model_errors_total`                        | counter   | provider, model, reason                                                                         | model gateway                    | same, when the outcome is not `ok` (reason = outcome)                                                                                                                                                                                                                                      |
| `kaiju_model_tokens_total`                        | counter   | provider, model, direction (`in` \| `out`), [team]                                              | model gateway                    | a call reports or is estimated usage                                                                                                                                                                                                                                                       |
| `kaiju_model_call_duration_seconds`               | histogram | provider, model                                                                                 | model gateway                    | a model call ends                                                                                                                                                                                                                                                                          |
| `kaiju_model_gateway_overhead_seconds`            | histogram | route                                                                                           | model gateway                    | a forwarded model call ends (KOBE-1084): the gateway's own time, from the request's arrival to its first request to Bifrost                                                                                                                                                                |
| `kaiju_model_first_byte_seconds`                  | histogram | provider, model, kind (`stream` \| `full`)                                                      | model gateway                    | same, when the answer had a body: from the request to Bifrost to the first byte of its answer's body                                                                                                                                                                                       |
| `kaiju_model_call_tokens`                         | histogram | direction                                                                                       | model gateway                    | tokens per call                                                                                                                                                                                                                                                                            |
| `kaiju_egress_requests_total`                     | counter   | outcome (`allowed` \| `denied` \| `failed`), reason                                             | egress proxy                     | a CONNECT or proxied request ends (reason: the audit's closed enum, `none` when allowed)                                                                                                                                                                                                   |
| `kaiju_mcp_calls_total`                           | counter   | connector, outcome                                                                              | mcp-proxy                        | a `tools/call` ends (`ok`, `refused`, `denied`, `upstream_failed`, ...)                                                                                                                                                                                                                    |
| `kaiju_mcp_call_duration_seconds`                 | histogram | connector                                                                                       | mcp-proxy                        | same                                                                                                                                                                                                                                                                                       |
| `kaiju_db_pool_connections`                       | gauge     | pool, state (`in_use` \| `idle`)                                                                | server, scheduler, egress, gw    | at scrape time (pools: `main`, `events` on the server, `rate` on the gateway)                                                                                                                                                                                                              |
| `kaiju_db_pool_waiting_clients`                   | gauge     | pool                                                                                            | server, scheduler, egress, gw    | at scrape time: queries waiting for a connection                                                                                                                                                                                                                                           |
| `kaiju_listen_reconnects_total`                   | counter   | listener (`server` \| `egress-proxy` \| `model-gateway`)                                        | all with LISTEN                  | a Postgres LISTEN connection is re-established after a loss                                                                                                                                                                                                                                |
| `kaiju_listen_lag_seconds`                        | histogram | listener (`server`)                                                                             | server, scheduler                | every LISTEN ping (30 s): from the NOTIFY the connection sends itself until it is heard (notify-queue lock, backlog, event loop); an echo missing after 10 s is recorded as 10 s                                                                                                           |
| `kaiju_job_runs_total`                            | counter   | task, outcome (`ok` \| `failed`)                                                                | server, scheduler                | a background job pass ends (`retention`, `audit-pii`, `scheduler`, `memory-reminders`, `memory-learn-sweep`, `team-reconcile`, `site-gauges`, `workspace-deletion`, `workspace-deletion-notices`, `smart-starters`, the skill and eval sweeps)                                             |
| `kaiju_job_duration_seconds`                      | histogram | task                                                                                            | server, scheduler                | same                                                                                                                                                                                                                                                                                       |
| `kaiju_background_failures_total`                 | counter   | task                                                                                            | server, scheduler                | a background job pass fails (KOBE-1107), also in loops that catch and log their own errors, and a failed off-request task (`background`: emails, audit rows); tasks below                                                                                                                  |
| `kaiju_shutdown_drain_timeouts_total`             | counter   | task                                                                                            | server, scheduler                | a shutdown stops waiting for background work still in flight after its time limit (KOBE-1176): `run-orchestrator`, the run orchestrator's tasks (run starts, stops, sweeps; 2 s). The log has `run orchestrator tasks did not finish before shutdown`                                      |
| `kaiju_sandbox_wire_refusals_total`               | counter   | reason (closed enum, below)                                                                     | server                           | the sandbox wire refuses an upgrade, a frame (answered with an `error` frame) or a connection (closed); a lease violation counts once, as `lease_violation`                                                                                                                                |

`kaiju_background_failures_total` `task` values: the timed jobs (`timeJob`, the same names as in
`kaiju_job_runs_total`) plus `audit-anchor`, `audit-forwarding`, `break-glass`, `approvals`,
`budgets`, `egress-requests`, `notification-emails`, `egress-blocked`, `offboarding`,
`connector-refresh`, `connector-protocol-recheck`, `git-health`, `git-conversion-resume`,
`git-mirror`, `model-gateway-sync`, `skill-default-sync`, `connector-skill-sync`,
`skill-usage-snapshot`, `skill-hash-recompute`, `skill-rescan`, `skill-mirror-sweep`, `skill-repo-check`,
`connector-tasks`, `hibernation`, `pod-reconciler`, `team-reconcile` (also a pass with a failed
namespace), `workspace-collector`, `system-health`, `sandbox-wire-sweep`, `run-ended` (the sandbox wire's
work after a run ends: binding its prompt entry, advancing the thread's queue), `elicitations`, `agent-questions`,
`skills-setup-mode-expiry`, `egress-header-reseal`, and `background`. The log line of the failure
(`<what> failed`, with the error) says why. A pass that only skipped (another replica held the
lock) is not a failure.

`kaiju_sandbox_wire_refusals_total` `reason` values: the upgrade's `bad_url`, `wrong_path`,
`forwarded`, `rate_limited`, `subprotocol`, `capacity`, `no_token`, `invalid_token`, `not_live`
(the sandbox is not live for that member), `not_allowed` (account deactivated or no longer a
member) and `other`; frames refused with `malformed_frame`, `unknown_type`, `unknown_thread`,
`unknown_run`, `run_not_active` (a late frame of an ended run) and `frame_too_large`; connections
closed as `unauthorized`, `unsupported_version` (Pi version), `protocol_error` and
`lease_violation`. Routine closes (replaced, hibernating, timeouts) are not counted.

`kaiju_send_step_duration_seconds` `step` values, in order (together they add up to the route's
latency, from the moment the metrics middleware sees the request): `auth` (the middleware in front
of the handler: session, Workspace, permission), `gate` (the member's run limit, a Workbench test
chat's draft check), `prepare` (app context, the viewed file, staged uploads), `lock` (opening the
transaction and locking the thread), `policy` (mentions, skill, account and budget, parent entry,
queue length, approval floor), `insert` (the queued run and its attachments), `wake` (promoting the
thread's queue: the run's start plan), `commit`, `dispatch` (handing a started run to the sandbox
router; the sandbox's own wake is after the response, in `kaiju_sandbox_wake_duration_seconds`)
and `reply`. A step that fails is not recorded; a repeated send (same idempotency key) records only
`auth` to `lock`, `commit` and `reply`. Buckets 1 ms to 5 s, fine around the 300 ms budget.

`kaiju_web_vital_*` `route` values are the web app's page patterns (`/threads`, `/agents/:id`,
`/admin/site/:section`, `/docs/*`; the list is in `services/server/src/routes/web-routes.ts`, kept
equal to `apps/web/app` by a test) or `other`, never the browser's path; `metric` is one of the four
above, and other names a browser sends (`FID`, Next's render timings) get no histogram. Signed-out
pages report nothing. Buckets have edges on the budgets (INP 200 ms, TTFB 800 ms, FCP 1.8 s, LCP
2.5 s).

`kaiju_model_gateway_overhead_seconds` covers everything the gateway does before it forwards a call:
session token, limits, the member's key and enabled models, run attribution, reading the request
body (so a slow upload counts), the budget reservation. Bifrost's time is not in it, nor is
relaying the answer. A call the gateway refuses itself has no sample; one repeated because Bifrost
had forgotten the key has one, up to the first attempt. Buckets 0.5 ms to 10 s.
`kaiju_model_first_byte_seconds` starts where the overhead ends (at the last attempt, when the
call was repeated), so it is Bifrost plus the provider; `kind` is `stream` for a server-sent event
stream. It is timed to the body, not the headers, which a stream may send before the first token.
A call Bifrost answers with an error is timed under `model="unlisted"`, like the other
`kaiju_model_*` metrics; one it never answers (unreachable, timed out, the caller hung up first)
has overhead and no first byte. Buckets 10 ms to 5 min.

"gw" is the model gateway. `kaiju_model_*` label the model only once Bifrost accepted the call (so
the id is in the site catalog and the member's virtual key); a refused call carries
`model="unlisted"`, `provider="unknown"`. The provider is the catalog id's `provider/` prefix.
`kaiju_mcp_*` name the connector only for calls the server allowed; others carry
`connector="unverified"` (the id in the URL is the sandbox's word until then).

Useful queries: run failure ratio
`sum(rate(kaiju_runs_finished_total{outcome!="completed"}[1h])) / sum(rate(kaiju_runs_finished_total[1h]))`;
p95 wake latency
`histogram_quantile(0.95, sum by (le) (rate(kaiju_sandbox_wake_duration_seconds_bucket[30m])))`
(its buckets are 2.5 s apart between 5 and 20 s, around the 20 s cold-start budget; the other
duration histograms use 5 ms to 10 min);
tokens per model per day `sum by (model) (increase(kaiju_model_tokens_total[1d]))`;
field INP p75 per page
`histogram_quantile(0.75, sum by (le, route) (rate(kaiju_web_vital_seconds_bucket{metric="INP"}[1d])))`;
gateway overhead p95
`histogram_quantile(0.95, sum by (le) (rate(kaiju_model_gateway_overhead_seconds_bucket[1h])))`;
time to first byte p95 per model, streams
`histogram_quantile(0.95, sum by (le, model) (rate(kaiju_model_first_byte_seconds_bucket{kind="stream"}[1h])))`;
send time per step
`sum by (step) (rate(kaiju_send_step_duration_seconds_sum[1h])) / sum by (step) (rate(kaiju_send_step_duration_seconds_count[1h]))`.

## Alerts

`metrics.prometheusRule.enabled` (off by default; needs the Prometheus Operator's CRDs) adds one
PrometheusRule with the groups below (KOBE-1004, KOBE-1072). Each group has its own `enabled`
(default `true` once the rule is on) and its thresholds under `metrics.prometheusRule.<group>`.
The Postgres groups need `postgres.mode=cnpg` and are left out with an external Postgres (alert on
its host and replication there instead); replication also needs [`metrics.cnpg.enabled`](#cloudnativepg).
Its labels are `metrics.prometheusRule.labels`, or `metrics.serviceMonitor.labels` when empty
(your Prometheus' `ruleSelector`, e.g. `release`). The rules select Kaiju's series by `namespace`
and `pod` (`<release>-<component>-…`), which the ServiceMonitor attaches; with your own scrape
job, keep those two labels.

```yaml
metrics:
  cnpg: { enabled: true } # for postgresReplication
  prometheusRule:
    enabled: true
    # the defaults:
    postgresCpuThrottling: { enabled: true, warning: 0.1, critical: 0.25, for: 15m }
    serviceDown: { enabled: true, for: 5m, podFor: 15m }
    modelGatewayErrors: { enabled: true, ratio: 0.05, minErrors: 5, for: 10m }
    listenLag: { enabled: true, p95Seconds: 1, for: 10m }
    sandboxStarts:
      { enabled: true, failures: 3, for: 5m, wakeP95Seconds: 20, minWakes: 5, wakeFor: 15m }
    postgresReplication: { enabled: true, lagSeconds: 30, for: 5m }
    backgroundFailures: { enabled: true, failures: 3, for: 15m }
```

| Rule (group)                                             | Expression (simplified)                                                                        | Threshold (default)                                    | What to do                                                                                                                                                                                                                                 |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `KaijuPostgresCPUThrottling` (postgresCpuThrottling)     | `kaiju:postgres_cpu_throttled_ratio:rate5m > warning`                                          | 10 % of CFS periods, 15 min; warning                   | Plan the large tier (`charts/kaiju/examples/postgres-large.yaml`, [install.md](install.md#postgres-sizing)).                                                                                                                               |
| `KaijuPostgresCPUThrottlingHigh` (postgresCpuThrottling) | `kaiju:postgres_cpu_throttled_ratio:rate5m > critical`                                         | 25 %, 15 min; critical                                 | Members see slow sends: move to the large tier now.                                                                                                                                                                                        |
| `KaijuPostgresReplicationLag` (postgresReplication)      | `max by (pod) (cnpg_pg_replication_lag) > lagSeconds`                                          | 30 s, 5 min; warning                                   | A failover now loses that much. Check the standby's node, disk and network; `kubectl cnpg status` ([install.md](install.md#high-availability-cloudnativepg)).                                                                              |
| `KaijuPostgresStandbysMissing` (postgresReplication)     | primary's `cnpg_pg_replication_streaming_replicas < instances - 1` (only with `instances` > 1) | any missing standby, 5 min; warning                    | A standby is down or not streaming: `kubectl cnpg status` names it; check its pod and volume.                                                                                                                                              |
| `KaijuServiceDown` (serviceDown), one per component      | `(sum(up{pod=~"<release>-<component>-…"}) or vector(0)) < 1`                                   | no target up, 5 min; critical                          | Every pod of that Deployment is down, unready or unscraped: `kubectl get pods -l app.kubernetes.io/component=<c>`, logs, events. If the pods are fine, check `metrics.scraper` and the ServiceMonitor.                                     |
| `KaijuTargetDown` (serviceDown)                          | `up{pod=~"<release>-(web\|server\|…)-…"} == 0`                                                 | one pod, 15 min (`podFor`); warning                    | One replica is unreachable while others serve: readiness, restarts, logs of that pod.                                                                                                                                                      |
| `KaijuModelGateway5xx` (modelGatewayErrors)              | `kaiju:model_gateway_5xx_ratio:rate10m > ratio and 5xx increase[10m] >= minErrors`             | 5 % and at least 5 errors in 10 min, 10 min; warning   | Model calls fail for members. `kaiju_model_errors_total` by provider and reason names the provider; check Bifrost's logs and the provider (Site console, Models and providers).                                                            |
| `KaijuListenLag` (listenLag)                             | `kaiju:listen_lag_seconds:p95_10m > p95Seconds`                                                | p95 1 s per pod, 10 min; warning                       | Streamed events, approvals and hints arrive late. Usually a saturated primary (see the throttling alerts) or the notify queue under heavy writes; check `pg_stat_activity` for `Lock` waits on the primary.                                |
| `KaijuSandboxStartFailures` (sandboxStarts)              | `sum(increase(kaiju_sandbox_wakes_total{outcome="failed"}[30m])) >= failures`                  | 3 in 30 min, 5 min; warning                            | Runs cannot start. The failed runs' errors and the server logs give the reason: isolation runtime, image pull (pinned sandbox image), volume attach, node capacity ([install.md](install.md#sandboxes)).                                   |
| `KaijuSandboxWakeSlow` (sandboxStarts)                   | `kaiju:sandbox_wake_seconds:p95_1h > wakeP95Seconds and wakes[1h] >= minWakes`                 | p95 20 s with at least 5 wakes in 1 h, 15 min; warning | Members wait at the start of runs: node image caches, Longhorn/volume attach times, node CPU.                                                                                                                                              |
| `KaijuBackgroundJobFailing` (backgroundFailures)         | `sum by (task) (increase(kaiju_background_failures_total[1h])) >= failures`                    | 3 failed passes of one task in 1 h, 15 min; warning    | A sweep, sync, reaper or refresh keeps failing (`task` names it). The server log has `<what> failed` with the error; the Site console's System health page shows the job's recent passes. `background`: off-request emails and audit rows. |

Recording rules: `kaiju:postgres_cpu_throttled_ratio:rate5m` and
`kaiju:postgres_cpu_usage_cores:rate5m` (per instance, from the kubelet's cAdvisor metrics of the
`postgres` container in the `<release>-pg-<n>` pods, which kube-prometheus-stack scrapes by
default), `kaiju:model_gateway_5xx_ratio:rate10m`, `kaiju:listen_lag_seconds:p95_10m` (per pod) and
`kaiju:sandbox_wake_seconds:p95_1h`.

Why these numbers:

- **Postgres CPU.** On the default 2-CPU pod KOBE-979 measured 3-4 % of periods throttled at 30
  concurrent sessions (send p95 169 ms) and about 30 % at 60 (send p95 1.7 s, thread reads near
  0.9 s). 10 % is well above a healthy 30-session load and well before members notice; 25 % is
  just under the level where sends took ten times longer. Standbys only replay WAL, so a throttled
  instance is in practice the primary (the alert's `pod` label names it).
- **Replication lag.** Replication is asynchronous (KOBE-967 HA-1), so the lag is what a failover
  would lose. CloudNativePG reports 0 while a standby has replayed everything it received, so a
  healthy standby on the cluster network sits at 0 to a few seconds; 30 s held for 5 minutes is a
  standby that has stopped keeping up, not a burst.
- **Service down.** `for: 5m` outlasts a rolling update (a new pod is ready within about a minute)
  and a node drain; `or vector(0)` also fires when the Deployment has no pod at all, which a plain
  `up == 0` misses. A single pod gets 15 minutes, since the others still serve.
- **Model gateway 5xx.** The 2027-01 baseline (KOBE-1049, `docs/perf/baseline-2027-01.md`): 820
  model calls in 7 days, all `ok`, so any sustained 5xx share is a fault. 5 % for 10 minutes is a
  provider or Bifrost outage, not one bad request; `minErrors` keeps a quiet install (a few calls
  an hour) from alerting on a single 502. Health probes are not counted.
- **LISTEN lag.** Healthy delivery is milliseconds (hints are flushed every 20 ms, KOBE-979; the
  first streamed event's p95 was 221 ms end to end at 30 sessions). Before KOBE-966's fix, notify
  lock waits over 1 s at 30 sessions were the degraded state members noticed; p95 above 1 s for
  10 minutes is that again. The ping runs every 30 s per pod, so 10 minutes is 20 samples.
- **Background jobs.** Jobs run every 10 s to once a day and retry on their next pass, so one
  failure (a database failover, a restart) heals itself. Three failed passes of the same task in
  an hour, still there 15 minutes later, is a job that is not recovering; a nightly job failing
  once shows on System health instead. Counted per pod with `increase()` (first sample after a
  restart not counted), summed per task over the server and scheduler pods.
- **Sandbox starts.** The baseline had no failed wake in 7 days (17 wakes). Three in 30 minutes is
  a pattern, not one unlucky node; Prometheus' `increase()` does not count a series' first sample,
  so the first failure after a server restart only shows from the second. The wake budget is p95
  under 20 s (KOBE-525; measured mean 13 s); the finer buckets of KOBE-1049 (2.5 s steps from 5
  to 20 s) make that p95 resolvable. With fewer than 5 wakes an hour one slow wake would be the
  p95, so the alert waits for enough of them.

## Starter dashboard

`charts/kaiju/dashboards/kaiju-overview.json` (Grafana, uid `kaiju-overview`, data source and
namespace variables): builds, sandboxes awake, approvals waiting, HTTP rates and latency, runs,
tools, approvals, models, sandboxes, team reconcile, egress, MCP, pools, LISTEN reconnects, job
failures, send steps and field web vitals (INP and LCP p75 per page, CLS), and workspace deletion (Workspaces per deletion state, halted deletions and stuck
namespaces, deleted rows and objects per minute). Import it by hand or set `metrics.grafanaDashboard.enabled`.

## Cardinality rules

Enforced in code (`packages/telemetry/src/metrics/naming.ts`, tests in `naming.test.ts` and
`registry.test.ts`):

- **Names**: `kaiju_` prefix, lower snake case, the unit in the name (`_seconds`, `_bytes`,
  `_tokens`); counters end in `_total` and nothing else does. A name is defined once.
- **Label names** come from a closed allowlist (`ALLOWED_LABELS`): component, version,
  build_sha, build_date, build_number, method, route, status, outcome, reason, kind, direction, provider, model,
  connector, task, pool, state, listener, process, phase, metric, step, team. The labels Prometheus attaches itself
  (`job`, `instance`, `service`, `namespace`, `pod`, `endpoint`, `container`, `node`, `le`,
  `quantile`) are refused: a clash would rename ours to `exported_*`. Anything that could hold a person or free text
  is refused at definition, with a clear error: user, thread, run or sandbox ids, prompt, email,
  message, content, text, query, url, path, ip, session, token, secret, name, title, body.
- **Label values** are identifiers only (letters, digits and `_ . : / { } * @ + -`, at most 128
  characters); anything else is recorded as `invalid`. Labels a call site passes but the metric did
  not declare are dropped.
- **Series cap**: at most 500 label sets per metric per process; later new ones are recorded with
  every label `overflow`, so a bug or a hostile caller cannot grow memory or the TSDB without
  bound. The cap is per process and lasts until it restarts; `overflow` series on a dashboard mean
  a label is not as bounded as it should be.
- **Team**: only as the opaque team uuid, only on `kaiju_runs_started_total`,
  `kaiju_runs_finished_total` and `kaiju_model_tokens_total`, and only with
  `metrics.teamLabel: true` (one series per team and label set: `kaiju_runs_finished_total` has five outcomes, so the
  500-series cap is reached at about 100 teams; beyond that, leave it off).
- Never a user id, thread id, run id, prompt, email or any text a member or a model wrote.

## Adding a metric

1. Define it in `packages/telemetry/src/metrics/catalog.ts` with `metrics.counter`, `.histogram`,
   `.gauge` or `.observe` (a new label name goes into `ALLOWED_LABELS` with what bounds it, and into
   the list above).
2. Record it where the event happens (`kaijuMetrics.<name>.inc(...)`); `timeJob(name, pass)` times
   a background job pass and `secondsSince(date)` gives a duration.
3. Add a row to the reference above (a test fails on a defined metric missing here) and a test that
   the metric moves when the event happens (`await metrics.value(name, labels)`).
