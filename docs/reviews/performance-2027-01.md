# Performance study 2027-01 (KOBE-1049 part 3)

Optimization and benchmarking study of Kaiju on the test install, build `122226-0`
(`16c080f2afd6`), 2026-12-23. Method, environment and every number: the baseline
[`docs/perf/baseline-2027-01.md`](../perf/baseline-2027-01.md) (rerun it for later comparisons).
Previous round: KOBE-525 ([`docs/perf-baseline-2026-10-30.md`](../perf-baseline-2026-10-30.md)),
KOBE-966/979/1004 (Postgres under load). Parts 1, 2 and 4 of KOBE-1049 are separate reports.

## Baseline summary

| Tier                         | Now (p95 unless noted)                                          | Budget   | KOBE-525 (2026-10-30)     |
| ---------------------------- | --------------------------------------------------------------- | -------- | ------------------------- |
| Web first-load JS            | 972–1007 KB gz on every route                                   | –        | 642–702 KB gz (**+50 %**) |
| Web LCP                      | median of routes 296 ms, worst `/` 884 ms                       | 2.5 s    | worst `/` 1 756 ms        |
| Web CLS                      | 4 routes over 0.1 (worst 0.715)                                 | 0.1 good | worst 0.635               |
| Web INP                      | not measurable (no field data since Langfuse's removal)         | 200 ms   | no samples                |
| Server routes (n ≥ 20)       | all ≤ ~250 ms except send 482 ms, workspace rebuild 421 ms      | 300 ms   | 8 routes over             |
| Slow statements (≥ 1 s, 7 d) | none from the application                                       | –        | –                         |
| Postgres primary CPU, idle   | 0.13 cores avg, 0.27 max (of 2); 43 tx/s                        | –        | –                         |
| Postgres at 30 / 60 sessions | 1.12 / 1.35 cores, send p95 169 ms / 1.7 s (KOBE-979)           | –        | –                         |
| Sandbox wake (hibernated)    | mean 13.0 s (n = 17), p95 not resolvable (10–30 s bucket)       | 20 s     | 13.2 s (n = 1)            |
| Model gateway                | chat p50 1.6 s / p95 4.7 s (model-bound); overhead not measured | –        | ~1 ms overhead            |
| CI `ci.yml` merge queue      | p50 15.7 min, p90 51 min; longest job 7–14 min                  | –        | –                         |

## Findings

1. **Idle Postgres time is per-Workspace polling.** With no chat load, ~0.13 backends are active on
   average; every top statement is a background sweep that each server replica runs for every
   active Workspace in its own `withTeam` transaction, almost always on empty tables. The parked
   connector task poller alone (every 2 s: orphan delete + claim) was **~30 %** of sampled busy
   time and **~26 %** of transactions (11 of 43/s). Its claim is cheap to execute (0.14 ms) but
   expensive to plan (1.28 ms: RLS plus six correlated sub-selects, re-planned on every call).
   This cost grows as Workspaces × replicas / interval: at 100 Workspaces and 2 replicas the same
   poller alone would plan ~100 claims/s. _Applied: A1._
2. **Web bundle grew 50 % in eight weeks** (642 → 972 KB gz minimum) with no budget in CI; every
   route, sign-in included, still loads the chat workspace (KOBE-530 kept the root layout). LCP is
   still fine on the LAN (median 296 ms), so this is a creep risk for slower links more than a
   problem today. _Proposal P1._
3. **CLS regressed** on `/admin/site/skill-tags` (0.715), `/admin/team/memory` (0.664 p95),
   `/admin/site` (0.559; was 0.076) and `/me/memory` (0.301): content arriving after first paint
   pushes the page down. _Proposal P2._
4. **Three measurement gaps:** no INP or field web vitals (they went to Langfuse); no
   `pg_stat_statements` (hot queries need sampling); the gateway's own overhead is not a metric and
   Bifrost's metrics are not scraped. And the wake histogram jumped from 10 s to 30 s, so the 20 s
   budget could not be checked. _Applied: A2 (wake buckets); proposals P3, P4, P5._
5. **Send is the slowest member-facing route**: `POST /v1/threads/:id/messages` p50 250 / p95 482 ms
   (n = 141). With the spans gone there is no split of where the time goes. _Proposal P6._
6. **The skill eval reaper costs 1.8–2.1 s per pass every 30 s on both server replicas** (40 k passes
   in 7 days; the try-lock rarely blocks because the two timers do not overlap), listing eval
   SandboxClaims namespace by namespace (16 API calls a pass) and walking every Workspace twice.
   _Proposal P7._
7. **Connector probes are still doubled** (KOBE-528): 2 065 probes in 7 days, every server replica
   refreshing each pinned connector. _Proposal P8._
8. **CI wall-time tail is runner queueing**: runs of 36–70 minutes had no job over 11 minutes.
   _Proposal P9._
9. Smaller: `withTeam` spends a round trip on its nested-scope check before `set_config` on every
   team transaction (~9 % of idle samples); four indexes (`run_usage_user_at_idx` 2.2 MB,
   `run_tokens_team_id_jti_pk`, `audit_log_actor_seq_idx`, `audit_log_category_seq_idx`) had no scan
   in 11.5 days. _Proposals P10, P11._

## Applied (with before/after)

| #   | Change                                                                                                                                                                                                                                                                                                                                 | PR          | Before                                                                                        | After                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| A1  | Connector task poller: one `EXISTS` check per Workspace (`taskWorkOf`) decides whether the orphan delete (only with an orphan) and the claim (only with an open task) run (`services/server/src/mcp/tasks/`). Tests first: an idle Workspace gets neither; an open task is still claimed and polled; an ended orphan is still dropped. | (poller PR) | per idle Workspace pass: 2 statements, Postgres plan+exec **1.83 ms**, round trip p50 3.89 ms | 1 statement, **0.30 ms** (−84 %), round trip p50 1.92 ms (dev Postgres) |
| A2  | Finer sandbox wake buckets (2.5 s steps from 5 to 20 s, then 25, 30, 45 s; `packages/telemetry`), test first                                                                                                                                                                                                                           | (this PR)   | all 17 wakes in one 10–30 s bucket; p95 "29 s" by interpolation                               | p95 resolvable to ±1.25 s around the 20 s budget (after deploy)         |
| A3  | Perf run: an empty `KAIJU_PERF_IDS` (the coordinator script always passes it) crashed `measure.perf.ts` (`JSON.parse("")`); now treated as none                                                                                                                                                                                        | (this PR)   | perf run failed before any page load                                                          | 375 page loads measured (this baseline)                                 |

Expected effect of A1 on the test install (to confirm after the deploy, below): Postgres busy
time from the poller ~40 ms/s → ~7 ms/s, i.e. roughly **−25 % of idle primary busy time**, and 11
fewer statements per second; no change for a Workspace with a task (one extra cheap statement).

## Proposals (not applied; one ticket each, with expected gain)

| #   | Proposal                                                                                                                                                                                                                                                         | Expected gain                                                               | Effort | Risk   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------ | ------ |
| P1  | First-load JS budget in CI (fail on > +5 % against a recorded size, from `route-bundle-stats.json`), then split the root layout so console, sign-in and docs routes do not load the chat workspace and assistant runtime (`next/dynamic` for the shell's panels) | stops the creep; console/sign-in first load could drop by half (~500 KB gz) | M      | medium |
| P2  | Fix the four CLS regressions (reserve space / skeletons for late content on skill tags, memory pages, Site home); add CLS p95 < 0.1 to the perf run's report                                                                                                     | CLS 0.3–0.7 → < 0.1 on those routes                                         | S      | low    |
| P3  | Field web vitals as Prometheus histograms (`kaiju_web_vital_*{metric,route}` from the existing `POST /v1/telemetry/web-vitals`), so INP has a source again                                                                                                       | INP and field LCP measurable; budget checks without a trace backend         | S      | low    |
| P4  | `pg_stat_statements` on the bundled CNPG cluster (chart parameter, off by default; needs a rolling restart), with the baseline's queries as a doc                                                                                                                | exact hottest queries instead of sampling; ~1–2 % CPU overhead              | S      | low    |
| P5  | Gateway overhead metric (shim time before the upstream request, and time to first byte) and `metrics.bifrost.enabled` on the test install                                                                                                                        | gateway overhead measurable (last direct number: ~1 ms, Oct)                | S      | low    |
| P6  | Step histograms for send (`POST /v1/threads/:id/messages`): gate, policy, insert, wake, as KOBE-527 did with spans                                                                                                                                               | find the 250 ms p50; budget 300 ms p95                                      | S      | low    |
| P7  | Skill eval reaper: one cluster-wide label-selected SandboxClaim list (if the sandbox RBAC allows; else keep per namespace) and a shared last-pass time so one replica reaps per interval                                                                         | ~−90 % of its Kubernetes API calls, −50 % passes (~2 s of work per 30 s)    | S      | low    |
| P8  | Connector refresh on one replica per interval (lease, like the reaper), KOBE-528's open item                                                                                                                                                                     | −50 % upstream probes                                                       | S      | low    |
| P9  | CI queue: fewer jobs per merge-queue run (fold `db-core` into the `db-server` shards, `static` into `unit`) or a larger hosted runner pool (Chris's call, hosted runners stay)                                                                                   | p90 wall 51 → ~20 min when the queue is the tail                            | M      | low    |
| P10 | The same "cheap check first" for the other per-Workspace sweeps on the idle profile (skill eval and agent scenario kicks every 5 s: 14 % of samples; queued-run and lease sweeps: 12 %), or one replica per sweep                                                | a further ~−25 % of idle Postgres time; scales with Workspaces × replicas   | M      | low    |
| P11 | `withTeam`: fold the nested-scope check into the `set_config` statement (one round trip fewer on every team transaction). Tenancy guard area: needs the `team-setters` guard and a security review                                                               | −1 round trip (~0.5–1 ms) per team transaction, request paths included      | S      | medium |
| P12 | Review the four never-scanned indexes over a 30-day window (they may serve rare reports), drop the unused                                                                                                                                                        | less write amplification on `run_usage`, `audit_log`                        | S      | low    |

Already covered elsewhere: Postgres CPU past ~30 sessions (KOBE-1004 large tier), NOTIFY lock
(KOBE-979, fixed).

## For the coordinator (needs a deploy or a decision)

1. Deploy the poller PR, then on the primary: `pg-activity-sample.sql` (2 min) and a 2-minute
   `xact_commit` delta. Expect the `WITH due AS` and `DELETE FROM connector_tasks` shapes to vanish
   from the profile (~30 % of rows) and a cheap `SELECT EXISTS … connector_tasks` in their place.
2. Deploy this PR's wake buckets; after a day, `histogram_quantile(0.95, …wake_duration…)` gives a
   real p95 against the 20 s budget.
3. Decisions for Chris (one each): load `pg_stat_statements` on the test install (P4, a Postgres
   restart); scrape Bifrost's metrics there (P5, a Helm value).
4. Next perf run: pass `KAIJU_PERF_IDS` with one id per dynamic route so the editors (`/me/agents/[id]`,
   skill drafts) are measured too.
