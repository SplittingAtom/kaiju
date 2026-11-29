# KOBE-854: Prometheus metrics on every Kaiju service

- **Status:** in review (not pushed; the coordinator pushes and opens the PR)
- **Branch / worktree:** `group-159-prometheus-metrics` in `../Kobe-g159`
- **Depends on:** none. DW-10 (workspace deletion metrics) builds on the helper.

## Plan

1. `packages/telemetry/src/metrics`: OTel metrics SDK + Prometheus exporter (server never started),
   a registry helper enforcing names, labels and a series cap, the catalog, the listener.
2. Per-service `/metrics` on `metrics.port` (9464); chart port, env, NetworkPolicy, ServiceMonitor,
   pod annotations, dashboard ConfigMap, Bifrost opt-in.
3. Core metric set recorded at existing seams, each with a test that it moves.
4. Docs: `docs/metrics.md`, install.md section + upgrade note, guide page
   `docs/guide/admin/metrics.md` (+ pointer in site-admin.md), dashboard
   `charts/kaiju/dashboards/kaiju-overview.json`.

## Decisions

- **Dependencies:** `@opentelemetry/sdk-metrics` 2.12.0 (already in the lock via the OTLP exporter)
  and `@opentelemetry/exporter-prometheus` 0.223.0, both Apache-2.0, pinned exactly so they share
  one sdk-metrics copy (a `^` pulled 2.12.1 beside 2.12.0). `pnpm licenses:update` run.
- **One registry per process, always recording.** Recording is in memory and cheap; the listener is
  started only with `KAIJU_METRICS_PORT`. Every metric is defined in `catalog.ts` (one place for
  DW-10; a test fails on a metric missing from docs/metrics.md).
- **Cardinality:** closed label allowlist + deny pattern (user, thread, prompt, email, ...),
  values restricted to identifier characters (else `invalid`), 500 series per metric (else
  `overflow`), team label only as a uuid, only on run/token counters, only behind
  `metrics.teamLabel`.
- **Sandbox-supplied ids are not labels until verified:** model ids only after Bifrost accepted the
  call (2xx; else `unlisted`), connector ids only for calls the server allowed (else `unverified`).
- **NetworkPolicy:** one `<release>-metrics` policy selects the six components, admits
  `metrics.port` from `metrics.scraper` only; with no selector `ingress: []`. A namespace selector
  always gets `kobe.splittingatom.io/team-namespace DoesNotExist`, so even a wrong selector never
  admits sandboxes. ServiceMonitor / podAnnotations / Bifrost refuse to render without a scraper.
- **Bifrost:** it serves `/metrics` on its API port 8080; documented and offered as opt-in
  `metrics.bifrost.enabled` (NetworkPolicy + second ServiceMonitor), off by default because the
  scraper then reaches Bifrost's API port.
- **Web:** dependency-free listener in `instrumentation.ts` serving `kaiju_build_info` only (keeps
  the OTel SDK out of the Next bundle; web holds no domain state).
- **Site gauges** (`kaiju_sandboxes_awake`, `kaiju_approvals_waiting`): scheduler only, every 60 s,
  via `scanTeams` (RLS kept), so the value is published once, not per replica.
- **Runs:** recorded from the existing run-transition bus (`run-metrics` job), on the process that
  applied the transition. `kind` = trigger (user | schedule).
- **Jobs:** `timeJob()` wraps the passes of retention, audit-pii, scheduler, memory reminders,
  memory learn sweep and every `every()` job; team reconcile from its summary.
- Tool calls count `rejected`/`approved` when a member was asked (`policy.pending` sent);
  `onDeferred` (server-approved tools) is passed through unchanged, so the wrapper never alters
  the decision path.
- Egress proxy has no HTTP API (healthz only), so no `kaiju_http_*` there; it has its own counter.
- Docs: guide page added (admin-facing); no "For agents" change (agents never see metrics). No audit
  events, no migrations, no API routes.

## Open questions (for Chris or the coordinator)

- Installing Prometheus/Grafana on gate1 is Chris's call (not done).
- `egress-proxy` `src/git/real-git.test.ts` "clones and fetches a larger repository" failed twice
  under the full parallel `pnpm test` (curl 52 empty reply, ~20 s) and passes alone and in the
  package run; the file and the git path are untouched here. Looks load-related; worth a flake
  ticket if CI sees it.
- `metrics.enabled` defaults to true (listener on, NetworkPolicy closed). Flip if Chris prefers off.

## Evidence (acceptance criteria → test or command output)

- **ac-1** `packages/telemetry/src/metrics/{naming,registry,server,catalog,http}.test.ts`;
  `THIRD_PARTY_LICENSES.md` row for exporter-prometheus.
- **ac-2** listener: `server.test.ts` (404/405/401/200), `services/server/src/startup/server.db.test.ts`
  ("serves /metrics on its own port"), web `apps/web/lib/telemetry/metrics-listener.test.ts`;
  chart `charts/kaiju/tests/metrics.test.ts` (ingress routes `http` only; default deny; scraper
  admitted; team namespace never admitted, also with a wrong selector; bearer env).
- **ac-3** runs/approvals/reconcile/site gauges `services/server/src/metrics/record.test.ts`; tool
  calls + approvals in `approvals/*.db.test.ts`; wakes/hibernations in
  `sandbox-lifecycle.db.test.ts`; site counts in `session-usage.db.test.ts`; LISTEN reconnect in
  `core/pg-listen.test.ts`; HTTP + pools + jobs + build info in telemetry tests; model calls/tokens
  `services/model-gateway/src/gateway-metrics.test.ts`; egress `egress-proxy/src/proxy.test.ts`;
  MCP `mcp-proxy/src/mcp.test.ts`.
- **ac-4** `charts/kaiju/tests/metrics.test.ts` (ServiceMonitor, annotations, enabled=false,
  port collision, Bifrost, dashboard ConfigMap).
- **ac-5** `docs/metrics.md`, `docs/install.md` "Metrics (Prometheus)" + upgrade note,
  `docs/guide/admin/metrics.md`, `charts/kaiju/dashboards/kaiju-overview.json`.
- **ac-6** coordinator, after deploying to gate1 (commands below).

## gate1 scrape check (ac-6, coordinator)

Run on the cluster node from `CLAUDE.local.md` ("Cluster access"); `K="sudo k3s kubectl"`, release
`kobe`, namespace `kobe-gate1` (adjust names if the Deployments are `kaiju-*`:
`$K -n kobe-gate1 get deploy`).

```bash
K="sudo k3s kubectl"; NS=kobe-gate1
# 1. Allowed scraper: a throwaway pod in a namespace the selector names. Set the selector first
#    (helm get values ... > v.yaml; add the block below; helm upgrade -f v.yaml --reset-values):
#      metrics: { scraper: { namespaceSelector: { kubernetes.io/metadata.name: kobe-gate1 },
#                            podSelector: { kaiju-scrape-check: "true" } } }
$K -n $NS get networkpolicy -o name | grep -- -metrics | xargs $K -n $NS get -o yaml | grep -A12 'ingress:'
SRV=$($K -n $NS get pod -l app.kubernetes.io/component=server -o jsonpath='{.items[0].status.podIP}')
GW=$($K -n $NS get pod -l app.kubernetes.io/component=model-gateway -o jsonpath='{.items[0].status.podIP}')
$K -n $NS run scrape-ok --rm -i --restart=Never --labels=kaiju-scrape-check=true \
  --image=curlimages/curl:8.11.1 -- sh -c \
  "curl -s -m 5 http://$SRV:9464/metrics | grep -E '^kaiju_(build_info|runs_finished_total|runs_started_total)'; \
   curl -s -m 5 http://$GW:9464/metrics | grep -E '^kaiju_(build_info|model_calls_total|model_tokens_total)'"
#    Expect kaiju_build_info{...build_sha="<sha>"} 1 on both; after one conversation (owner sign-in,
#    one message) kaiju_runs_*_total and kaiju_model_*_total > 0.
# 2. Same pod without the label: refused (curl times out, exit 28).
$K -n $NS run scrape-no --rm -i --restart=Never --image=curlimages/curl:8.11.1 -- \
  curl -s -m 5 -o /dev/null -w '%{http_code}\n' http://$SRV:9464/metrics; echo "exit $?"
# 3. From a sandbox (team) namespace: refused.
TEAMNS=$($K get ns -l kobe.splittingatom.io/team-namespace=true -o jsonpath='{.items[0].metadata.name}')
$K -n $TEAMNS run scrape-team --rm -i --restart=Never --labels=kaiju-scrape-check=true \
  --image=curlimages/curl:8.11.1 -- curl -s -m 5 -o /dev/null http://$SRV:9464/metrics; echo "exit $?"
#    The team namespace's admission policy may refuse the pod outright; either way no scrape.
#    Alternative: exec into a running sandbox pod (`$K -n $TEAMNS get pods`) and
#    `curl -m 5 http://$SRV:9464/metrics` (or python urllib) → timeout.
# 4. Without a selector at all (port-forward bypasses NetworkPolicy):
$K -n $NS port-forward $($K -n $NS get deploy -l app.kubernetes.io/component=server -o name) 9464:9464 &  # then: curl -s localhost:9464/metrics | head
```

Remove the scraper block again afterwards if Chris does not want it kept.
