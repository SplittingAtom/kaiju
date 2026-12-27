# KOBE-854: Prometheus metrics on every Kaiju service

- **Status:** merged (PR #758); earlier: in review (not pushed; the coordinator pushes and opens the PR)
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
- Bifrost `/metrics` behind its governance (admin) login is unverified (review LOW-5): check with
  a one-off scrape of `<release>-bifrost:80/metrics` from the scraper pod; documented as unverified.
- `egress-proxy` `src/git/real-git.test.ts` "clones and fetches a larger repository" failed twice
  under the full parallel `pnpm test` (curl 52 empty reply, ~20 s) and passes alone and in the
  package run; the file and the git path are untouched here. Looks load-related; worth a flake
  ticket if CI sees it.
- `metrics.enabled` defaults to true (listener on, NetworkPolicy closed). Flip if Chris prefers off.

## Review fixes (fix-first, 2026-11-29)

- HIGH-1 `metrics: first-party` in `tools/license-check/inventory.yaml` chartValues;
  `pnpm license:check` green.
- MEDIUM-1 labels `service` → `component`, `job` → `task`; Prometheus target labels (`job`,
  `instance`, `service`, `namespace`, `pod`, `endpoint`, `container`, `node`, `le`, `quantile`)
  refused in naming.ts (test); dashboard and docs updated.
- MEDIUM-2 run metrics count message runs only (kind from the row, recorded in
  `OrchestratorCore.notify`); test that started == finished after a mixed set.
- LOW-1 an approval lost with its connection counts as expired (DB test). LOW-2 help text fixed.
  LOW-3 chart refuses a namespace-only selector naming the release namespace (test), docs say to
  always set a pod selector. LOW-4 gate1 commands scrape every server, scheduler and gateway pod
  and test sandboxes from inside a sandbox / a throwaway labelled namespace. LOW-5 documented as
  unverified. INFO: overflow permanence, ~100-team cap and the Secret newline are in docs.
- Skipped: none.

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
# Every pod that records runs or model calls (counters are per process: the replica that applied a
# transition, the scheduler for scheduled runs, each gateway replica for its own calls).
IPS=$($K -n $NS get pod -l 'app.kubernetes.io/component in (server,scheduler,model-gateway)' \
  -o jsonpath='{range .items[*]}{.metadata.labels.app\.kubernetes\.io/component}={.status.podIP} {end}')
echo "$IPS"
$K -n $NS run scrape-ok --rm -i --restart=Never --labels=kaiju-scrape-check=true \
  --image=curlimages/curl:8.11.1 -- sh -c "for p in $IPS; do echo \"== \$p\"; \
    curl -s -m 5 http://\${p#*=}:9464/metrics | grep -E '^kaiju_(build_info|runs_(started|finished)_total|model_(calls|tokens)_total)'; done"
#    Expect kaiju_build_info{component=...,build_sha="<sha>"} 1 on every pod; after one
#    conversation (owner sign-in, one message), summed over the pods, kaiju_runs_*_total and
#    kaiju_model_*_total > 0.
SRV=$(echo "$IPS" | tr ' ' '\n' | grep '^server=' | head -1 | cut -d= -f2)
# 2. A pod in the release namespace without the label: refused (curl times out, exit 28).
$K -n $NS run scrape-no --rm -i --restart=Never --image=curlimages/curl:8.11.1 -- \
  curl -s -m 5 -o /dev/null -w '%{http_code}\n' http://$SRV:9464/metrics; echo "exit $?"
# 3. From a sandbox: exec into a running sandbox pod (its team namespace's egress policy may also
#    stop it; the receiving-side proof is the chart test). Expect a timeout.
TEAMNS=$($K get ns -l kobe.splittingatom.io/team-namespace=true -o jsonpath='{.items[0].metadata.name}')
SBX=$($K -n $TEAMNS get pod -o name | head -1)
$K -n $TEAMNS exec $SBX -c agent -- python3 -c \
  "import urllib.request;urllib.request.urlopen('http://$SRV:9464/metrics',timeout=5)"; echo "exit $?"
#    Receiving side only (optional): a throwaway namespace labelled like a team namespace, outside
#    Kaiju's set, with the scraper label; the curl must time out. Delete it afterwards.
$K create ns kaiju-np-check && $K label ns kaiju-np-check kobe.splittingatom.io/team-namespace=true
$K -n kaiju-np-check run scrape-team --rm -i --restart=Never --labels=kaiju-scrape-check=true \
  --image=curlimages/curl:8.11.1 -- curl -s -m 5 -o /dev/null http://$SRV:9464/metrics; echo "exit $?"
$K delete ns kaiju-np-check
# 4. Without a selector at all (port-forward bypasses NetworkPolicy):
$K -n $NS port-forward $($K -n $NS get deploy -l app.kubernetes.io/component=server -o name) 9464:9464 &  # then: curl -s localhost:9464/metrics | head
```

Remove the scraper block again afterwards if Chris does not want it kept.
