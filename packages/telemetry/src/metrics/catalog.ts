import { MetricsRegistry, SECONDS_BUCKETS } from "./registry.js";

/**
 * Every Kaiju metric (KOBE-854), defined once on the process-wide registry and documented in
 * docs/metrics.md (a test fails on a metric missing there). Recording is in memory and cheap, so
 * call sites record whether or not the listener is on.
 *
 * Adding metrics (DW-10 workspace deletion, ...): define them here with the helper (names and
 * labels follow naming.ts; a test rejects personal or free-text labels), record at the call
 * site, document them in docs/metrics.md, and add a test that the metric moves.
 */
export const metrics = new MetricsRegistry();

const TOKEN_BUCKETS = [100, 1_000, 4_000, 16_000, 64_000, 256_000, 1_000_000];
const LONG_SECONDS = [1, 5, 15, 30, 60, 120, 300, 600, 1_800, 3_600, 7_200];
/** Sandbox wakes: fine around the 20 s cold-start budget (KOBE-525), where the test install's wakes land. */
const WAKE_SECONDS = [0.5, 1, 2.5, 5, 7.5, 10, 12.5, 15, 17.5, 20, 25, 30, 45, 60, 120, 300];
/** LISTEN lag (KOBE-1072): milliseconds when healthy, up to the 10 s probe timeout. */
const LISTEN_SECONDS = [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
/**
 * Field web vitals (KOBE-1082): edges on the budgets (INP 200 ms, TTFB 800 ms, FCP 1.8 s, LCP
 * 2.5 s; "good" and "poor" thresholds of web.dev) so a budget check reads a bucket, not a guess.
 */
const WEB_VITAL_SECONDS = [0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 0.8, 1, 1.8, 2.5, 4, 6, 10, 30];
/** Cumulative layout shift, a unitless score: 0.1 is good, over 0.25 poor. */
const CLS_BUCKETS = [0.01, 0.025, 0.05, 0.1, 0.15, 0.25, 0.5, 1, 2];
/** Send steps (KOBE-1085): single milliseconds to a few seconds, fine around the 300 ms budget. */
const STEP_SECONDS = [
  0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.15, 0.2, 0.3, 0.5, 1, 2.5, 5,
];
/** The model gateway's own time per call (KOBE-1084): about 1 ms when healthy (KOBE-525). */
const GATEWAY_OVERHEAD_SECONDS = [
  0.0005, 0.001, 0.0015, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];
/** Time to a model's first byte (KOBE-1084): embeddings in milliseconds, reasoning in minutes. */
const FIRST_BYTE_SECONDS = [
  0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 0.75, 1, 1.5, 2, 3, 5, 7.5, 10, 15, 30, 60, 120, 300,
];

export const kaijuMetrics = {
  // ---- every service --------------------------------------------------------------------------
  buildInfo: metrics.gauge({
    name: "kaiju_build_info",
    help: "Always 1; labels name the running build.",
    labels: ["component", "version", "build_sha", "build_date", "build_number"],
  }),
  httpRequests: metrics.counter({
    name: "kaiju_http_requests_total",
    help: "HTTP requests answered, by method, route template and status code.",
    labels: ["method", "route", "status"],
  }),
  httpRequestDuration: metrics.histogram({
    name: "kaiju_http_request_duration_seconds",
    help: "Time to answer an HTTP request (to the response headers for streams).",
    labels: ["method", "route"],
    buckets: SECONDS_BUCKETS,
  }),
  listenReconnects: metrics.counter({
    name: "kaiju_listen_reconnects_total",
    help: "Postgres LISTEN connections re-established after a loss, by listener.",
    labels: ["listener"],
  }),
  listenLag: metrics.histogram({
    name: "kaiju_listen_lag_seconds",
    help: "Time from a NOTIFY the LISTEN connection sends itself (its 30 s ping) until it is heard, by listener.",
    labels: ["listener"],
    buckets: LISTEN_SECONDS,
  }),
  jobRuns: metrics.counter({
    name: "kaiju_job_runs_total",
    help: "Background job passes, by task (the job) and outcome (ok | failed).",
    labels: ["task", "outcome"],
  }),
  jobDuration: metrics.histogram({
    name: "kaiju_job_duration_seconds",
    help: "Duration of a background job pass, by task (the job).",
    labels: ["task"],
    buckets: SECONDS_BUCKETS,
  }),
  backgroundFailures: metrics.counter({
    name: "kaiju_background_failures_total",
    help: "Failed background work (KOBE-1107), by task: a scheduled job's failed pass (sweeps, syncs, reapers, refreshes) or `background` for off-request tasks.",
    labels: ["task"],
  }),
  shutdownDrainTimeouts: metrics.counter({
    name: "kaiju_shutdown_drain_timeouts_total",
    help: "Shutdowns that stopped waiting for background work still in flight after its time limit (KOBE-1176), by task.",
    labels: ["task"],
  }),

  // ---- web (field web vitals, KOBE-1082; server records what browsers report) ---------------
  webVitalDuration: metrics.histogram({
    name: "kaiju_web_vital_seconds",
    help: "Field web vitals the browsers report, by metric (TTFB | FCP | LCP | INP) and web route pattern.",
    labels: ["metric", "route"],
    buckets: WEB_VITAL_SECONDS,
  }),
  webVitalLayoutShift: metrics.histogram({
    name: "kaiju_web_vital_cls_ratio",
    help: "Cumulative layout shift (a unitless score) the browsers report, by web route pattern.",
    labels: ["route"],
    buckets: CLS_BUCKETS,
  }),

  webRequestFailures: metrics.counter({
    name: "kaiju_web_request_failures_total",
    help: 'Browser requests to Kaiju that got no HTTP answer (KOBE-1155), as the web reports them: kind network (no answer after the one retry; the member saw "Kaiju is unreachable") or recovered (the retry answered), by method and API area.',
    labels: ["kind", "method", "route"],
  }),

  // ---- send (server, KOBE-1085) -------------------------------------------------------------
  sendStepDuration: metrics.histogram({
    name: "kaiju_send_step_duration_seconds",
    help: "Time spent in each step of sending a message (POST /v1/threads/:id/messages), by step.",
    labels: ["step"],
    buckets: STEP_SECONDS,
  }),

  // ---- runs, tools, approvals (server) -------------------------------------------------------
  runsStarted: metrics.counter({
    name: "kaiju_runs_started_total",
    help: "Runs handed to a sandbox, by kind.",
    labels: ["kind"],
    team: true,
  }),
  runsFinished: metrics.counter({
    name: "kaiju_runs_finished_total",
    help: "Runs that reached a final state, by outcome.",
    labels: ["outcome"],
    team: true,
  }),
  runDuration: metrics.histogram({
    name: "kaiju_run_duration_seconds",
    help: "Run duration from start to its final state, by outcome.",
    labels: ["outcome"],
    buckets: LONG_SECONDS,
  }),
  toolCalls: metrics.counter({
    name: "kaiju_tool_calls_total",
    help: "Tool calls the server decided, by tool kind and outcome.",
    labels: ["kind", "outcome"],
  }),
  approvalsRequested: metrics.counter({
    name: "kaiju_approvals_requested_total",
    help: "Approvals asked of a member.",
    labels: [],
  }),
  approvalsAnswered: metrics.counter({
    name: "kaiju_approvals_answered_total",
    help: "Approvals answered, by outcome (approved | denied).",
    labels: ["outcome"],
  }),
  approvalsExpired: metrics.counter({
    name: "kaiju_approvals_expired_total",
    help: "Approvals that expired unanswered.",
    labels: [],
  }),
  approvalWait: metrics.histogram({
    name: "kaiju_approval_wait_seconds",
    help: "Time from asking to answer or expiry, by outcome (approved | denied | expired).",
    labels: ["outcome"],
    buckets: LONG_SECONDS,
  }),
  agentQuestions: metrics.counter({
    name: "kaiju_agent_questions_total",
    help: "Agent questions (ask_user, KOBE-1169) resolved, by status (answered | skipped | replied | timed_out | declined | cancelled).",
    labels: ["status"],
  }),
  agentQuestionWait: metrics.histogram({
    name: "kaiju_agent_question_wait_seconds",
    help: "Time an agent question waited from its card to its end, by status (declined ones never wait).",
    labels: ["status"],
    buckets: LONG_SECONDS,
  }),
  approvalsWaiting: metrics.gauge({
    name: "kaiju_approvals_waiting",
    help: "Approvals currently waiting for an answer (site-wide; set by the scheduler).",
    labels: [],
  }),

  // ---- sandboxes and teams --------------------------------------------------------------------
  sandboxWireRefusals: metrics.counter({
    name: "kaiju_sandbox_wire_refusals_total",
    help: "Sandbox-wire upgrades, frames and connections the server refused (KOBE-1107), by reason (a closed enum).",
    labels: ["reason"],
  }),
  sandboxWakes: metrics.counter({
    name: "kaiju_sandbox_wakes_total",
    help: "Sandbox wakes, by outcome (ok | failed).",
    labels: ["outcome"],
  }),
  sandboxWakeDuration: metrics.histogram({
    name: "kaiju_sandbox_wake_duration_seconds",
    help: "Time from wake request to a ready sandbox.",
    labels: [],
    buckets: WAKE_SECONDS,
  }),
  sandboxHibernations: metrics.counter({
    name: "kaiju_sandbox_hibernations_total",
    help: "Sandboxes hibernated, by reason.",
    labels: ["reason"],
  }),
  sandboxesAwake: metrics.gauge({
    name: "kaiju_sandboxes_awake",
    help: "Sandboxes currently awake (site-wide; set by the scheduler every minute).",
    labels: [],
  }),
  teamReconcileRuns: metrics.counter({
    name: "kaiju_team_reconcile_runs_total",
    help: "Team namespace reconcile passes, by outcome (ok | failed).",
    labels: ["outcome"],
  }),
  teamReconcileFailures: metrics.counter({
    name: "kaiju_team_reconcile_failures_total",
    help: "Teams whose namespace failed to reconcile in a pass.",
    labels: [],
  }),
  teamReconcileGenerationSkips: metrics.counter({
    name: "kaiju_team_reconcile_generation_skips_total",
    help: "Team namespaces a process left alone because its config generation is not the chart's current one (a rolling upgrade or rollback), by kind (reconcile | setup).",
    labels: ["kind"],
  }),

  // ---- workspace deletion (server; KOBE-793, spec delete-workspace §5.16) ----------------------
  workspaceDeletionRows: metrics.counter({
    name: "kaiju_workspace_deletion_rows_total",
    help: "Rows the workspace deletion job deleted, by phase (the deletion step).",
    labels: ["phase"],
  }),
  workspaceDeletionBatchDuration: metrics.histogram({
    name: "kaiju_workspace_deletion_batch_duration_seconds",
    help: "Duration of one workspace deletion batch, by phase (the deletion step).",
    labels: ["phase"],
    buckets: SECONDS_BUCKETS,
  }),
  workspaceDeletionObjects: metrics.counter({
    name: "kaiju_workspace_deletion_objects_total",
    help: "Objects the workspace deletion job deleted from object storage, or left because rows reference them, by outcome (deleted | kept).",
    labels: ["outcome"],
  }),
  workspaceDeletionHalted: metrics.gauge({
    name: "kaiju_workspace_deletion_halted",
    help: "Workspace deletions halted, by reason (legal_hold | failed); set by the job's leader.",
    labels: ["reason"],
  }),
  workspaceDeletions: metrics.gauge({
    name: "kaiju_workspace_deletions",
    help: "Workspaces by deletion state (requested | pending_deletion | deleting | deleted; KOBE-797); set by the deletion job's leader.",
    labels: ["state"],
  }),
  workspaceDeletionNamespacesStuck: metrics.gauge({
    name: "kaiju_workspace_deletion_namespaces_stuck",
    help: "Workspace namespaces terminating for more than 30 minutes during a deletion (KOBE-795); set by the job's leader.",
    labels: [],
  }),

  // ---- model gateway --------------------------------------------------------------------------
  modelCalls: metrics.counter({
    name: "kaiju_model_calls_total",
    help: "Model calls forwarded to Bifrost, by provider, catalog model id and outcome.",
    labels: ["provider", "model", "outcome"],
  }),
  modelTokens: metrics.counter({
    name: "kaiju_model_tokens_total",
    help: "Model tokens, by provider, catalog model id and direction (in | out).",
    labels: ["provider", "model", "direction"],
    team: true,
  }),
  modelErrors: metrics.counter({
    name: "kaiju_model_errors_total",
    help: "Model calls that failed, by provider, catalog model id and reason.",
    labels: ["provider", "model", "reason"],
  }),
  modelCallDuration: metrics.histogram({
    name: "kaiju_model_call_duration_seconds",
    help: "Model call duration through the gateway, by provider and catalog model id.",
    labels: ["provider", "model"],
    buckets: SECONDS_BUCKETS,
  }),
  modelGatewayOverhead: metrics.histogram({
    name: "kaiju_model_gateway_overhead_seconds",
    help: "The gateway's own time before a model call's first upstream request, by route template.",
    labels: ["route"],
    buckets: GATEWAY_OVERHEAD_SECONDS,
  }),
  modelFirstByte: metrics.histogram({
    name: "kaiju_model_first_byte_seconds",
    help: "Time from the upstream request to the first byte of its answer's body, by provider, catalog model id and kind (stream | full).",
    labels: ["provider", "model", "kind"],
    buckets: FIRST_BYTE_SECONDS,
  }),
  modelCallTokens: metrics.histogram({
    name: "kaiju_model_call_tokens",
    help: "Tokens per model call, by direction (in | out).",
    labels: ["direction"],
    buckets: TOKEN_BUCKETS,
  }),

  // ---- proxies --------------------------------------------------------------------------------
  egressRequests: metrics.counter({
    name: "kaiju_egress_requests_total",
    help: "Egress proxy requests, by outcome (allowed | denied) and reason.",
    labels: ["outcome", "reason"],
  }),
  mcpCalls: metrics.counter({
    name: "kaiju_mcp_calls_total",
    help: "MCP proxy tool calls, by connector id and outcome.",
    labels: ["connector", "outcome"],
  }),
  mcpCallDuration: metrics.histogram({
    name: "kaiju_mcp_call_duration_seconds",
    help: "MCP proxy tool call duration, by connector id.",
    labels: ["connector"],
    buckets: SECONDS_BUCKETS,
  }),
} as const;

/** A Postgres pool as `pg` exposes it. */
export interface PoolCounts {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
}

const pools = new Map<string, PoolCounts>();

metrics.observe(
  {
    name: "kaiju_db_pool_connections",
    help: "Postgres pool connections, by pool and state (in_use | idle).",
    labels: ["pool", "state"],
  },
  () =>
    [...pools].flatMap(([pool, p]) => [
      { labels: { pool, state: "in_use" }, value: p.totalCount - p.idleCount },
      { labels: { pool, state: "idle" }, value: p.idleCount },
    ]),
);
metrics.observe(
  {
    name: "kaiju_db_pool_waiting_clients",
    help: "Queries waiting for a Postgres pool connection, by pool.",
    labels: ["pool"],
  },
  () => [...pools].map(([pool, p]) => ({ labels: { pool }, value: p.waitingCount })),
);

/** Reports a pool's connections at scrape time under a fixed name (main, rate, events ...). */
export function observePool(name: string, pool: PoolCounts): void {
  pools.set(name, pool);
}

/** Times a background job pass: counts it by outcome, records its duration, rethrows. */
export async function timeJob<T>(job: string, pass: () => Promise<T>): Promise<T> {
  const startedAt = process.hrtime.bigint();
  const done = (outcome: "ok" | "failed") => {
    kaijuMetrics.jobRuns.inc({ task: job, outcome });
    kaijuMetrics.jobDuration.observe(
      { task: job },
      Number(process.hrtime.bigint() - startedAt) / 1e9,
    );
  };
  try {
    const result = await pass();
    done("ok");
    return result;
  } catch (err) {
    done("failed");
    countBackgroundFailure(job);
    throw err;
  }
}

/**
 * One failed pass of background work that catches its own errors (KOBE-1107): a job's loop that
 * logs and goes on, so `timeJob` never sees it. `task` is the job's fixed name.
 */
export function countBackgroundFailure(task: string): void {
  kaijuMetrics.backgroundFailures.inc({ task });
}

/**
 * A shutdown that gave up waiting for background work still in flight after its time limit
 * (KOBE-1176): the work is cut by the process exit. `task` is the fixed name of the work.
 */
export function countShutdownDrainTimeout(task: string): void {
  kaijuMetrics.shutdownDrainTimeouts.inc({ task });
}

/** Seconds since a `Date` (or epoch ms), for duration histograms; never negative. */
export function secondsSince(start: Date | number, now = Date.now()): number {
  const t = typeof start === "number" ? start : start.getTime();
  return Math.max(0, (now - t) / 1000);
}
