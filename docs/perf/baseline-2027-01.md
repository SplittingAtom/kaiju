# Performance baseline 2027-01 (KOBE-1049 part 3)

The second full baseline after [KOBE-525](../perf-baseline-2026-10-30.md) (2026-10-30). Same
budgets; Langfuse is gone (2026-11-12), so backend latencies now come from Prometheus
(`docs/metrics.md`) and Postgres statistics instead of trace spans. Findings and proposals are in
[`docs/reviews/performance-2027-01.md`](../reviews/performance-2027-01.md). Rerun every section
below the same way and put the numbers side by side.

## Environment

| Item           | Value                                                                                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install        | the test install (k3s, Helm chart `charts/kaiju`), measured 2026-12-23 ~07:30–08:30 UTC                                                                                             |
| Build          | `122226-0`, sha `16c080f2afd6` (main 2026-12-22 plus the Bifrost 2.9 branch), deployed 2026-12-22                                                                                   |
| Replicas       | server 2, scheduler 1, model gateway 2, web 1, mcp-proxy 1, egress-proxy 1; CloudNativePG 3 instances (async), small tier (1–2 CPU, 2 GiB)                                          |
| Data           | 24 Workspaces (11 active), 27 users, database 332 MB (`thread_entries` 131 MB, `run_events` 94 MB); Postgres up 11.5 days, 32 M commits since                                       |
| Load           | ordinary use only (the coordinator, the browser suite, agents' checks); no load test. Idle background: 43 transactions/s                                                            |
| Web lab client | Playwright 1.55.1 container on the build host (same LAN as the cluster), 5 loads per route                                                                                          |
| Local build    | `next build` of main `8f80264dc` (26 commits after the deployed build; 8 files of `apps/web` changed, ~300 lines: sizes within ~1 KB of the deployed build) on an amd64 workstation |

## Method

| Measure                       | How                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bundle per route              | `pnpm --filter @kaiju/web... build`, then `npm run perf:bundles` in `e2e/browser` (first-load JS from `.next/diagnostics/route-bundle-stats.json`, gzip per chunk)                                                                                                                                                                                                  |
| Route load (TTFB/FCP/LCP/CLS) | the coordinator's perf-run script (`npm run perf:measure` in `e2e/browser` inside the Playwright container) (KOBE-525 run, `e2e/browser/perf/`); dynamic `[id]` routes not visited (no `KAIJU_PERF_IDS`)                                                                                                                                                            |
| INP                           | not measurable: the lab run does not interact, and the web-vitals field data went to Langfuse, which is gone (proposal P6 in the report)                                                                                                                                                                                                                            |
| Hottest queries               | `pg_stat_statements` is **not** loaded (`shared_preload_libraries` is empty; loading it needs a Postgres restart, not done). Instead: [`pg-table-stats.sql`](pg-table-stats.sql) and a 2-minute sampling profile of `pg_stat_activity` ([`pg-activity-sample.sql`](pg-activity-sample.sql)); the slow-statement log (`log_min_duration_statement` = 1 s) for 7 days |
| Query plans                   | `EXPLAIN (ANALYZE)` of the top sampled statements on a throwaway migrated database on the dev Postgres (app role, RLS on, `withTeam` transaction), 500 runs each after 50 warm-ups                                                                                                                                                                                  |
| Route latency                 | Prometheus `kaiju_http_request_duration_seconds` over 7 days (`increase` of `_count`/`_sum`, `histogram_quantile` of `_bucket`, by job, method, route); buckets 5 ms…10 min, so percentiles between buckets are interpolated                                                                                                                                        |
| Sandbox wake                  | `kaiju_sandbox_wake_duration_seconds` (7 days) and the server's `sandbox woken` log lines (`ms`, `claim_ms`)                                                                                                                                                                                                                                                        |
| Model gateway                 | `kaiju_http_request_duration_seconds` of the gateway job and `kaiju_model_call_duration_seconds`; Bifrost's own metrics are not scraped on the test install (`metrics.bifrost.enabled` off)                                                                                                                                                                         |
| Event stream fan-out, PG CPU  | not re-run: the KOBE-979 harness needs a Helm change (an egress rule for the stub model) and loads the install for 5 min per run; KOBE-979's numbers (2026-12-12) are reused                                                                                                                                                                                        |
| Container CPU                 | cAdvisor `container_cpu_usage_seconds_total`, 24 h average and 7-day max of 5-minute rates                                                                                                                                                                                                                                                                          |
| CI wall time                  | `gh run list --workflow ci.yml` 2026-12-09..23 (681 runs), created → last update; per-job times from `gh run view --json jobs` for 13 merge-queue runs                                                                                                                                                                                                              |

## Results

### Web: first-load JS (local build)

All 95 routes ship **3110–3218 KB raw / 972–1007 KB gzipped** (mean 980 KB gz). KOBE-525:
2071–2257 KB raw / 642–702 KB gz: **+50 % in eight weeks**, still one root-layout bundle for every
route (sign-in included). Largest: `/admin/team/memory` 3218 / 1007, `/admin/site/memory` 3212 /
1005, `/me/memory` 3205 / 1002, `/admin/site/audit` 3196 / 1000. 26 chunks on `/`; the largest
are app code (828 KB raw, the chat and panels), the assistant runtime (445 KB) and React (263 +
229 KB). CodeMirror, pdf.js and mermaid's renderer are already lazy; the `yaml` package is in the
first load (via the context viewer).

**After KOBE-1080** (ledger `docs/ledger/KOBE-1080.md`): the chat loads lazily under the
workspace and not at all outside it: 243–447 KB gz per route (mean 435; sign-in 264, `/` 386).
CI now fails a route more than 5 % over `e2e/browser/perf/bundle-baseline.json`
(`node e2e/browser/perf/check-budget.ts`; `--update` records intended growth). From then on
the bundle measure counts the `next/dynamic` chunks a route preloads.

### Web: lab run (p50 / p95, 5 loads per route, 75 routes, 375 loads)

Across routes: TTFB median p95 41 ms (max 130), FCP 104 ms (max 184), **LCP median p95 296 ms,
max 884 ms (`/`)**: every route is far inside the 2.5 s budget, and the cold TTFB of `/` seen in
KOBE-525 (1.1 s) is gone (40 ms p95). **CLS regressed on four routes** past the 0.1 "good" line:
`/admin/site/skill-tags` 0.715, `/admin/team/memory` 0.664 (p95; p50 0.11), `/admin/site` 0.559
(KOBE-525: 0.076), `/me/memory` 0.301; another three are at 0.18–0.24.

<details><summary>Full table</summary>

| Route                              | Visits | JS first load (KB raw / gz) | TTFB ms  | FCP ms    | LCP ms    | CLS           | DOM ready ms | Load ms   |
| ---------------------------------- | ------ | --------------------------- | -------- | --------- | --------- | ------------- | ------------ | --------- |
| `/`                                | 5      | 3110 / 972                  | 36 / 40  | 80 / 92   | 620 / 884 | 0.030 / 0.040 | 99 / 267     | 116 / 295 |
| `/admin`                           | 5      | 3110 / 972                  | 35 / 46  | 84 / 168  | 84 / 168  | 0.032 / 0.042 | 93 / 186     | 93 / 233  |
| `/admin/site`                      | 5      | 3150 / 986                  | 42 / 58  | 96 / 156  | 272 / 336 | 0.548 / 0.559 | 103 / 138    | 105 / 171 |
| `/admin/site/appearance`           | 5      | 3158 / 989                  | 38 / 49  | 88 / 116  | 256 / 284 | 0.029 / 0.040 | 102 / 105    | 102 / 117 |
| `/admin/site/audit`                | 5      | 3196 / 1000                 | 38 / 47  | 96 / 120  | 260 / 296 | 0.029 / 0.040 | 102 / 105    | 104 / 177 |
| `/admin/site/audit-forwarding`     | 5      | 3121 / 977                  | 37 / 45  | 84 / 96   | 248 / 288 | 0.029 / 0.038 | 96 / 106     | 97 / 113  |
| `/admin/site/backup`               | 5      | 3127 / 978                  | 38 / 45  | 88 / 100  | 264 / 272 | 0.032 / 0.043 | 98 / 111     | 99 / 120  |
| `/admin/site/break-glass`          | 5      | 3131 / 980                  | 34 / 43  | 92 / 96   | 264 / 296 | 0.029 / 0.029 | 102 / 110    | 106 / 110 |
| `/admin/site/connectors`           | 5      | 3184 / 995                  | 34 / 48  | 96 / 116  | 284 / 300 | 0.029 / 0.043 | 100 / 111    | 103 / 177 |
| `/admin/site/egress`               | 5      | 3128 / 979                  | 36 / 40  | 92 / 112  | 268 / 284 | 0.038 / 0.050 | 102 / 119    | 102 / 194 |
| `/admin/site/health`               | 5      | 3128 / 979                  | 40 / 46  | 88 / 116  | 252 / 272 | 0.038 / 0.042 | 100 / 106    | 100 / 115 |
| `/admin/site/invites`              | 5      | 3122 / 977                  | 32 / 39  | 84 / 100  | 452 / 520 | 0.029 / 0.043 | 93 / 100     | 97 / 100  |
| `/admin/site/isolation`            | 5      | 3121 / 976                  | 38 / 48  | 96 / 160  | 500 / 560 | 0.043 / 0.046 | 103 / 169    | 103 / 169 |
| `/admin/site/legal-hold`           | 5      | 3134 / 980                  | 37 / 41  | 84 / 100  | 256 / 268 | 0.074 / 0.076 | 90 / 104     | 93 / 104  |
| `/admin/site/memory`               | 5      | 3212 / 1005                 | 34 / 130 | 100 / 184 | 576 / 664 | 0.040 / 0.043 | 86 / 198     | 89 / 265  |
| `/admin/site/models`               | 5      | 3166 / 990                  | 30 / 39  | 84 / 88   | 252 / 272 | 0.029 / 0.043 | 90 / 99      | 90 / 108  |
| `/admin/site/observability`        | 5      | 3123 / 977                  | 38 / 42  | 88 / 124  | 240 / 268 | 0.029 / 0.043 | 98 / 136     | 100 / 136 |
| `/admin/site/policy-floor`         | 5      | 3132 / 980                  | 32 / 40  | 92 / 100  | 276 / 324 | 0.145 / 0.147 | 90 / 120     | 91 / 219  |
| `/admin/site/portable-break-glass` | 5      | 3140 / 981                  | 39 / 43  | 92 / 104  | 268 / 380 | 0.029 / 0.043 | 92 / 105     | 96 / 105  |
| `/admin/site/retention`            | 5      | 3121 / 977                  | 33 / 40  | 80 / 108  | 252 / 260 | 0.040 / 0.040 | 91 / 102     | 91 / 111  |
| `/admin/site/roles`                | 5      | 3128 / 979                  | 38 / 41  | 88 / 92   | 276 / 280 | 0.105 / 0.117 | 99 / 106     | 99 / 108  |
| `/admin/site/settings`             | 5      | 3155 / 986                  | 37 / 47  | 88 / 120  | 320 / 412 | 0.038 / 0.038 | 99 / 107     | 99 / 122  |
| `/admin/site/skill-blocklist`      | 5      | 3125 / 978                  | 35 / 39  | 88 / 116  | 252 / 268 | 0.046 / 0.054 | 100 / 105    | 100 / 116 |
| `/admin/site/skill-registry`       | 5      | 3142 / 982                  | 32 / 37  | 84 / 128  | 276 / 364 | 0.029 / 0.041 | 95 / 114     | 96 / 159  |
| `/admin/site/skill-review`         | 5      | 3122 / 977                  | 30 / 44  | 88 / 92   | 256 / 256 | 0.029 / 0.040 | 99 / 103     | 99 / 103  |
| `/admin/site/skill-tags`           | 5      | 3154 / 986                  | 31 / 45  | 84 / 92   | 252 / 268 | 0.710 / 0.715 | 95 / 103     | 96 / 166  |
| `/admin/site/sso`                  | 5      | 3139 / 982                  | 36 / 37  | 84 / 92   | 248 / 256 | 0.049 / 0.054 | 96 / 102     | 96 / 102  |
| `/admin/site/sso-mappings`         | 5      | 3125 / 978                  | 33 / 39  | 88 / 112  | 252 / 288 | 0.029 / 0.043 | 98 / 101     | 100 / 106 |
| `/admin/site/teams`                | 5      | 3159 / 986                  | 34 / 65  | 92 / 164  | 256 / 312 | 0.029 / 0.040 | 105 / 153    | 107 / 155 |
| `/admin/site/usage`                | 5      | 3129 / 979                  | 24 / 49  | 72 / 116  | 260 / 260 | 0.067 / 0.071 | 86 / 104     | 86 / 117  |
| `/admin/site/users`                | 5      | 3128 / 979                  | 37 / 41  | 88 / 164  | 276 / 416 | 0.041 / 0.057 | 97 / 178     | 99 / 178  |
| `/admin/team`                      | 5      | 3150 / 986                  | 37 / 44  | 100 / 108 | 260 / 284 | 0.098 / 0.140 | 94 / 110     | 96 / 110  |
| `/admin/team/agent-evaluation`     | 5      | 3120 / 976                  | 20 / 39  | 84 / 96   | 252 / 336 | 0.029 / 0.040 | 84 / 106     | 97 / 107  |
| `/admin/team/agents/new`           | 5      | 3118 / 975                  | 17 / 39  | 84 / 104  | 400 / 436 | 0.040 / 0.042 | 75 / 103     | 75 / 104  |
| `/admin/team/audit`                | 5      | 3193 / 999                  | 35 / 52  | 100 / 156 | 256 / 328 | 0.029 / 0.040 | 97 / 169     | 97 / 169  |
| `/admin/team/break-glass`          | 5      | 3120 / 976                  | 33 / 46  | 100 / 116 | 272 / 292 | 0.029 / 0.043 | 99 / 112     | 100 / 112 |
| `/admin/team/budgets`              | 5      | 3133 / 980                  | 15 / 39  | 64 / 88   | 252 / 272 | 0.040 / 0.043 | 77 / 97      | 77 / 105  |
| `/admin/team/connectors`           | 5      | 3136 / 982                  | 18 / 34  | 80 / 116  | 232 / 284 | 0.040 / 0.054 | 75 / 102     | 77 / 106  |
| `/admin/team/default-agent`        | 5      | 3121 / 976                  | 36 / 44  | 104 / 112 | 392 / 528 | 0.038 / 0.043 | 91 / 103     | 93 / 105  |
| `/admin/team/egress`               | 5      | 3126 / 978                  | 33 / 37  | 84 / 108  | 244 / 272 | 0.038 / 0.048 | 95 / 96      | 96 / 103  |
| `/admin/team/follow-ups`           | 5      | 3119 / 976                  | 36 / 43  | 88 / 124  | 252 / 380 | 0.038 / 0.042 | 99 / 111     | 99 / 113  |
| `/admin/team/git`                  | 5      | 3166 / 990                  | 35 / 54  | 92 / 128  | 264 / 292 | 0.029 / 0.041 | 103 / 115    | 103 / 129 |
| `/admin/team/inventory`            | 5      | 3122 / 976                  | 28 / 42  | 88 / 100  | 268 / 276 | 0.079 / 0.088 | 92 / 101     | 92 / 109  |
| `/admin/team/invites`              | 5      | 3123 / 977                  | 15 / 42  | 72 / 88   | 252 / 272 | 0.040 / 0.043 | 88 / 99      | 88 / 103  |
| `/admin/team/members`              | 5      | 3130 / 979                  | 20 / 41  | 92 / 104  | 324 / 416 | 0.081 / 0.090 | 87 / 106     | 87 / 106  |
| `/admin/team/memory`               | 5      | 3218 / 1007                 | 37 / 41  | 92 / 108  | 424 / 504 | 0.110 / 0.664 | 97 / 102     | 99 / 110  |
| `/admin/team/models`               | 5      | 3127 / 978                  | 33 / 40  | 84 / 88   | 264 / 308 | 0.038 / 0.040 | 96 / 99      | 99 / 100  |
| `/admin/team/policy`               | 5      | 3136 / 981                  | 30 / 39  | 88 / 120  | 284 / 360 | 0.071 / 0.157 | 98 / 108     | 98 / 123  |
| `/admin/team/retention`            | 5      | 3121 / 977                  | 17 / 18  | 76 / 100  | 256 / 280 | 0.030 / 0.040 | 78 / 90      | 78 / 106  |
| `/admin/team/schedules`            | 5      | 3121 / 976                  | 20 / 25  | 76 / 100  | 268 / 428 | 0.040 / 0.040 | 89 / 91      | 91 / 97   |
| `/admin/team/skill-review`         | 5      | 3124 / 978                  | 23 / 75  | 84 / 176  | 248 / 368 | 0.033 / 0.044 | 93 / 157     | 95 / 159  |
| `/admin/team/skills`               | 5      | 3157 / 986                  | 35 / 39  | 80 / 108  | 276 / 288 | 0.231 / 0.238 | 95 / 97      | 96 / 159  |
| `/admin/team/smart-starters`       | 5      | 3134 / 980                  | 33 / 40  | 88 / 104  | 264 / 300 | 0.183 / 0.194 | 93 / 103     | 95 / 103  |
| `/admin/team/storage`              | 5      | 3127 / 978                  | 20 / 34  | 80 / 92   | 272 / 320 | 0.038 / 0.040 | 90 / 94      | 93 / 96   |
| `/admin/team/usage`                | 5      | 3125 / 978                  | 14 / 42  | 64 / 100  | 404 / 504 | 0.038 / 0.040 | 73 / 101     | 73 / 109  |
| `/agents`                          | 5      | 3157 / 987                  | 36 / 57  | 88 / 124  | 420 / 500 | 0.040 / 0.072 | 98 / 134     | 98 / 200  |
| `/agents/new`                      | 5      | 3112 / 973                  | 21 / 38  | 76 / 96   | 472 / 588 | 0.040 / 0.043 | 83 / 106     | 86 / 106  |
| `/forgot-password`                 | 5      | 3113 / 973                  | 15 / 21  | 48 / 88   | 48 / 88   | 0.000 / 0.000 | 89 / 251     | 104 / 440 |
| `/invite`                          | 5      | 3116 / 974                  | 15 / 28  | 44 / 80   | 196 / 448 | 0.002 / 0.002 | 69 / 236     | 83 / 236  |
| `/link-sign-in`                    | 5      | 3114 / 974                  | 12 / 50  | 44 / 80   | 44 / 80   | 0.002 / 0.002 | 79 / 122     | 79 / 219  |
| `/me/approvals`                    | 5      | 3126 / 977                  | 21 / 39  | 88 / 92   | 288 / 292 | 0.105 / 0.145 | 95 / 106     | 95 / 106  |
| `/me/connectors`                   | 5      | 3130 / 979                  | 26 / 39  | 84 / 92   | 260 / 304 | 0.077 / 0.129 | 93 / 101     | 99 / 101  |
| `/me/memory`                       | 5      | 3205 / 1002                 | 38 / 61  | 92 / 176  | 292 / 364 | 0.236 / 0.301 | 101 / 187    | 105 / 188 |
| `/me/projects`                     | 5      | 3119 / 976                  | 21 / 35  | 76 / 84   | 248 / 280 | 0.029 / 0.039 | 88 / 95      | 88 / 103  |
| `/me/schedules`                    | 5      | 3122 / 977                  | 36 / 43  | 88 / 96   | 264 / 268 | 0.039 / 0.042 | 100 / 107    | 101 / 111 |
| `/me/settings`                     | 5      | 3119 / 975                  | 15 / 39  | 80 / 104  | 292 / 340 | 0.096 / 0.108 | 93 / 116     | 93 / 125  |
| `/me/shared-cases`                 | 5      | 3118 / 975                  | 33 / 37  | 84 / 96   | 244 / 260 | 0.030 / 0.040 | 94 / 108     | 96 / 109  |
| `/me/sign-in-methods`              | 5      | 3116 / 974                  | 39 / 42  | 96 / 100  | 248 / 268 | 0.029 / 0.043 | 99 / 109     | 106 / 109 |
| `/me/skills`                       | 5      | 3135 / 980                  | 36 / 39  | 88 / 92   | 300 / 316 | 0.105 / 0.113 | 99 / 100     | 100 / 100 |
| `/me/skills/quick-setup`           | 5      | 3130 / 979                  | 20 / 39  | 68 / 92   | 228 / 260 | 0.029 / 0.042 | 78 / 106     | 87 / 106  |
| `/reset-password`                  | 5      | 3114 / 973                  | 28 / 29  | 56 / 72   | 196 / 384 | 0.001 / 0.001 | 90 / 243     | 112 / 243 |
| `/setup`                           | 5      | 3115 / 974                  | 12 / 26  | 32 / 76   | 176 / 460 | 0.001 / 0.001 | 73 / 230     | 99 / 230  |
| `/sign-in`                         | 5      | 3119 / 975                  | 25 / 52  | 76 / 124  | 76 / 124  | 0.000 / 0.000 | 112 / 229    | 170 / 229 |
| `/threads`                         | 5      | 3110 / 972                  | 32 / 36  | 76 / 84   | 452 / 532 | 0.104 / 0.143 | 89 / 96      | 90 / 96   |
| `/tree`                            | 5      | 3110 / 972                  | 34 / 39  | 76 / 80   | 432 / 544 | 0.029 / 0.047 | 95 / 100     | 95 / 100  |

</details>

### Server: route latency (Prometheus, 7 days to 2026-12-23 07:30 UTC)

141 routes with at least 5 requests, 1.72 M requests. `POST /v1/sandbox/session` is the agents'
long poll (by design, ~20 s) and `/v1/chat/completions` includes the model. By total time (the
"hottest"), excluding those two and health checks:

| Service   | Route                                        | n       | total s | mean ms | p50 ms | p95 ms | p99 ms |
| --------- | -------------------------------------------- | ------- | ------- | ------- | ------ | ------ | ------ |
| mcp-proxy | `POST /internal/v1/probe`                    | 2 065   | 744     | 360     | 348    | 886    | 1 616  |
| server    | `GET /v1/notifications`                      | 9 563   | 416     | 44      | 42     | 92     | 99     |
| server    | `GET /internal/v1/telemetry/config`          | 100 797 | 270     | 3       | 3      | 5      | 30     |
| mcp-proxy | `POST /v1/mcp/:connectorId`                  | 2 001   | 142     | 71      | 49     | 235    | 793    |
| server    | `GET /v1/me/teams`                           | 1 648   | 95      | 57      | 51     | 134    | 240    |
| server    | `POST /internal/v1/mcp/connectors/:id/tools` | 987     | 65      | 65      | 55     | 208    | 398    |
| mcp-proxy | `POST /internal/v1/prompts`                  | 839     | 63      | 75      | 60     | 286    | 457    |
| server    | `GET /v1/threads/activity`                   | 1 484   | 54      | 36      | 36     | 80     | 156    |
| gateway   | `POST /v1/embeddings`                        | 205     | 53      | 259     | 192    | 765    | 1 990  |
| server    | `GET /v1/workspace/rebuild`                  | 599     | 52      | 87      | 24     | 421    | 764    |
| server    | `GET /v1/workspace/files`                    | 1 539   | 47      | 30      | 28     | 50     | 151    |
| server    | `GET /v1/team/budgets/status`                | 1 158   | 38      | 33      | 26     | 87     | 215    |
| server    | `POST /v1/threads/:id/messages`              | 141     | 38      | 267     | 250    | 482    | 650    |

Over the 300 ms p95 budget (n ≥ 20; upstream- or model-bound routes as KOBE-527/528 ruled): the
probe (upstream MCP), `POST /v1/threads/:id/messages` **482 ms** (send; p50 250), `GET
/v1/workspace/rebuild` 421 ms (p50 24). Every other server route with n ≥ 20 is at or under
~250 ms p95. `GET /v1/site/sessions` and `/v1/site/summary` reach ~950 ms p95 on n < 20 (Site
console tiles).

### Postgres (primary)

| Measure                                 | Value                                                                                                                                                |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU (24 h avg / 7-day max of 5-min avg) | 0.13 / 0.27 cores of 2 (standbys 0.01 / 0.02)                                                                                                        |
| Transactions                            | 43/s idle (2-minute delta); 32/s average over 11.5 days; 213/s during the web lab run                                                                |
| Cache hit                               | 99.99 % (blocks); 23 temp files in 11.5 days (9.9 MB)                                                                                                |
| Slow statements (≥ 1 s, 7 days)         | 1, a manual `psql` query; **no application statement took 1 s**                                                                                      |
| Deadlocks                               | 0                                                                                                                                                    |
| Busiest writes                          | `system_health_latest` 579 k updates (all HOT), `runs` 274 k updates, `run_events` 228 k inserts                                                     |
| Unused indexes (largest)                | `run_usage_user_at_idx` 2.2 MB, `run_tokens_team_id_jti_pk` 0.8 MB, `audit_log_actor_seq_idx` / `category_seq_idx` 0.7 MB each (0 scans since start) |

Sampling profile at idle (2 min, 6 000 samples, 796 active-backend rows; ~0.13 backends active on
average, matching the CPU above). Server 87 %, scheduler 12 %. Top statement shapes:

| Share | Statement (caller)                                                                              |
| ----: | ----------------------------------------------------------------------------------------------- |
|  25 % | connector task claim `WITH due AS … UPDATE connector_tasks` (`mcp/tasks/store.ts` `claimDue`)   |
|   7 % | skill eval kick `SELECT 1 FROM skill_eval_results … LIMIT 1` (skill eval sweep, every 5 s)      |
|   7 % | agent scenario kick `SELECT 1 FROM agent_scenario_results … LIMIT 1` (same sweep)               |
|   5 % | connector task orphan `DELETE FROM connector_tasks …` (`dropOrphans`)                           |
|   6 % | queued-runs sweep `SELECT DISTINCT q.thread_id FROM runs q JOIN threads …` (server + scheduler) |
|   9 % | `withTeam`'s nested-scope check and `set_config` (every team transaction)                       |
|   5 % | sandbox lease sweep `SELECT l.run_id … FROM sandbox_run_leases l JOIN runs …`                   |

Every one is a per-Workspace background sweep on empty or near-empty tables; under chat load the
hot path is the run-event ingest (KOBE-979). Plans on the dev Postgres (empty tables, app role,
RLS; ms, p50):

| Statement                | planning | execution | in a `withTeam` tx (round trip) |
| ------------------------ | -------: | --------: | ------------------------------: |
| `claimDue`               |    1.279 |     0.138 |                 3.52 (p95 5.91) |
| `dropOrphans`            |    0.328 |     0.081 |                 1.84 (p95 3.13) |
| `taskWorkOf` (KOBE-1049) |    0.257 |     0.038 |                 2.22 (p95 4.86) |

Planning dominates: RLS policies plus the claim's six correlated sub-selects are planned on every
call (Drizzle sends unnamed statements).

### Event stream fan-out and Postgres CPU under load (KOBE-979, reused)

Not re-run (see Method). KOBE-979 phase 2, 2026-12-12, CNPG 3 instances, stub model:

| Sessions | send p95 | first event p95 | thread read p95 | PG primary CPU (of 2) | throttled periods |
| -------- | -------- | --------------- | --------------- | --------------------- | ----------------- |
| 30       | 169 ms   | 221 ms          | 59 ms           | 1.12 cores            | ~3–4 %            |
| 60       | 1 696 ms | 2 183 ms        | 833 ms          | 1.35 (1.45 peak)      | ~30 %             |

Hints: one NOTIFY payload per append (~71/s at 30 sessions), in at most one NOTIFY transaction per
pod per 20 ms; no lock waits at 30 or 60 sessions.

### Sandbox wake

17 wakes in 7 days, all `ok`; mean **13.0 s** (KOBE-525: one cold start, 13.2 s). All 17 fall in
the 10–30 s histogram bucket, so `histogram_quantile` reports p50 20 s / p95 29 s by interpolation
only; the budget (p95 < 20 s) cannot be checked from the metric (finer buckets: applied, see the
report). Server log lines since the last deploy (n = 3): wake 12.2–14.3 s, claim 287–826 ms.
Awake sandboxes: 0–3 at a time.

### Model gateway

| Route                    | n   | mean ms | p50 ms | p95 ms |
| ------------------------ | --- | ------- | ------ | ------ |
| `/v1/chat/completions`   | 640 | 1 972   | 1 648  | 4 732  |
| `/v1/embeddings`         | 205 | 259     | 192    | 765    |
| `/anthropic/v1/messages` | 2   | 2 470   | –      | –      |

820 model calls (612 `ollama/deepseek-v4.1-flash`, 202 local embeddings, 3 Anthropic), all `ok`.
The route time stops at the response headers of a stream and the call time at its end, so the
shim's own overhead cannot be derived from these two (proposal P7). KOBE-525's span measurement
(~1 ms around the model) is the last direct number.

### Containers (24 h average CPU, cores)

server 0.26 (2 pods), Postgres 0.20 (3 instances), Bifrost 0.023, scheduler 0.018, model gateway
0.003, mcp-proxy 0.002, web 0.002, egress-proxy < 0.001.

### CI wall time (`ci.yml`, 2026-12-09..23)

| Event              | n   | p50 min | p90 min | max min |
| ------------------ | --- | ------- | ------- | ------- |
| merge_group ok     | 178 | 15.7    | 51.3    | 90.5    |
| merge_group failed | 20  | 17.4    | 56.3    | 58.1    |
| push ok            | 357 | 14.5    | 42.1    | 837     |
| push failed        | 68  | 13.0    | 39.9    | 101.5   |

The longest job is 7–14 min (`db-server` shards, `unit`, `db-core`) in every sampled merge-queue
run, including runs of 36, 45 and 70 minutes wall: the tail is waiting for hosted runners, not
work.

## How to rerun

1. `pnpm --filter @kaiju/web... build`; `cd e2e/browser && npm run perf:bundles`.
2. The coordinator's perf run (`npm run perf:measure` in `e2e/browser`, Playwright container) from a checkout of main.
   Since KOBE-1081 its report ends with the CLS budget, and the run fails when any route's CLS
   p95 is at or over 0.1.
3. On the primary: `pg-table-stats.sql`, `pg-activity-sample.sql`, and a 2-minute
   `pg_stat_database.xact_commit` delta; the slow log is the Postgres container's log
   (`duration:` lines).
   With `postgres.cnpg.pgStatStatements.enabled` (KOBE-1083) also
   [`pg-stat-statements.sql`](pg-stat-statements.sql), for exact numbers instead of samples
   ([how](pg-stat-statements.md)).
4. Prometheus (from inside the cluster): the queries in the Method table, `[7d]` windows.
5. `gh run list --workflow ci.yml --created <from>..<to> --limit 1500 --json …`.
