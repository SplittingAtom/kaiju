import { apiRequest, type ApiResult } from "../api/client";

/**
 * An agent's test scenarios and scenario runs (KOBE-1032's routes, used by the builder's Test
 * section and the conversation's Run card, KOBE-1039; spec docs/specs/agent-builder.md 5.7, AB-6,
 * AB-20, AB-21), and the builder's dry run (5.8). Team and personal agents, under `/v1/agents`
 * with the active team. Responses arrive camelized.
 */
const enc = encodeURIComponent;
const base = (agentId: string) => `/v1/agents/${enc(agentId)}`;

export const SCENARIO_TITLE_MAX = 200;
export const SCENARIO_PROMPT_MAX = 8000;
export const SCENARIO_EXPECTED_MAX = 2000;

export interface AgentScenario {
  readonly id: string;
  readonly title: string;
  readonly prompt: string;
  readonly expected: string | null;
  readonly position: number;
  readonly updatedAt: string;
}

export interface ScenarioList {
  readonly scenarios: readonly AgentScenario[];
  readonly max: number;
  readonly canEdit: boolean;
}

export interface ScenarioInput {
  readonly title: string;
  readonly prompt: string;
  readonly expected: string | null;
}

/** "≈ $X, ≈ N min" before Run (AB-20). */
export interface ScenarioEstimate {
  readonly executions: number;
  readonly costUsd: number | null;
  readonly minutes: number;
  readonly basis: "team_history" | "own_history" | "suite_size";
}

export interface ScenarioEstimateView {
  readonly estimate: ScenarioEstimate;
  /** The draft revision estimated: Run sends it back (a draft that moved on is refused). */
  readonly revision: number;
  readonly compareVersion: number | null;
  /** A budget or cap that would refuse a start now, and why. */
  readonly blocked: { readonly code: string; readonly message: string } | null;
}

export interface ScenarioRunTarget {
  /** Undefined: all of them (Run all). */
  readonly scenarioIds?: readonly string[] | undefined;
  /** Compare with this published version, side by side. */
  readonly compareVersion?: number | undefined;
}

export type ScenarioRunStatus =
  "queued" | "running" | "completed" | "failed" | "cancelled" | "budget_stopped";

export interface ScenarioRun {
  readonly id: string;
  readonly requestedBy: string;
  readonly draftRevision: number | null;
  readonly compareVersion: number | null;
  readonly status: ScenarioRunStatus;
  readonly scenarios: readonly { readonly id: string; readonly title: string }[];
  readonly estimate: ScenarioEstimate | null;
  readonly progress: { readonly done: number; readonly total: number };
  readonly totals: {
    readonly passed: number;
    readonly failed: number;
    readonly errors: number;
    readonly executions: number;
    readonly costUsd: number;
  } | null;
  readonly failure: { readonly code?: string; readonly message?: string } | null;
  readonly startedAt: string;
  readonly finishedAt: string | null;
}

export interface ScenarioToolCall {
  readonly tool: string;
  readonly outcome: "allowed" | "denied" | "skipped";
  readonly reason?: string;
  readonly isError?: boolean;
}

export interface ScenarioResult {
  readonly scenarioId: string;
  readonly side: "draft" | "version";
  readonly state: string;
  /** The draft revision (draft side) or version (version side) it really ran on. */
  readonly tested: number | null;
  readonly outcome: string | null;
  readonly reply: string | null;
  readonly toolCalls: readonly ScenarioToolCall[];
  readonly verdict: "pass" | "fail" | null;
  readonly verdictReason: string | null;
  readonly tokensIn: number | null;
  readonly tokensOut: number | null;
  readonly costUsd: number | null;
  readonly judgeCostUsd: number | null;
}

export interface ScenarioRunDetail {
  readonly run: ScenarioRun;
  readonly results: readonly ScenarioResult[];
  readonly draft: { readonly currentRevision: number; readonly changedSince: boolean };
}

const runBody = (t: ScenarioRunTarget) => ({
  ...(t.scenarioIds ? { scenario_ids: [...t.scenarioIds] } : {}),
  ...(t.compareVersion === undefined ? {} : { compare_version: t.compareVersion }),
});

const wire = (s: ScenarioInput) => ({
  title: s.title.trim(),
  prompt: s.prompt.trim(),
  ...(s.expected !== null && s.expected.trim() !== "" ? { expected: s.expected.trim() } : {}),
});

export function listScenarios(teamId: string, agentId: string): Promise<ApiResult<ScenarioList>> {
  return apiRequest(`${base(agentId)}/scenarios`, { teamId });
}

export function createScenario(
  teamId: string,
  agentId: string,
  input: ScenarioInput,
): Promise<ApiResult<{ readonly scenario: AgentScenario }>> {
  return apiRequest(`${base(agentId)}/scenarios`, { method: "POST", json: wire(input), teamId });
}

export function updateScenario(
  teamId: string,
  agentId: string,
  scenarioId: string,
  input: ScenarioInput,
): Promise<ApiResult<{ readonly scenario: AgentScenario }>> {
  const { expected, ...rest } = wire(input);
  return apiRequest(`${base(agentId)}/scenarios/${enc(scenarioId)}`, {
    method: "PUT",
    // Clearing the expected behaviour sends null.
    json: { ...rest, expected: expected ?? null },
    teamId,
  });
}

export function deleteScenario(
  teamId: string,
  agentId: string,
  scenarioId: string,
): Promise<ApiResult<unknown>> {
  return apiRequest(`${base(agentId)}/scenarios/${enc(scenarioId)}`, {
    method: "DELETE",
    teamId,
  });
}

/** Save as scenario: the member's last message in their test chat, proposed (nothing saved). */
export function scenarioFromThread(
  teamId: string,
  agentId: string,
  threadId: string,
): Promise<ApiResult<{ readonly scenario: ScenarioInput }>> {
  return apiRequest(`${base(agentId)}/scenarios/from-thread`, {
    method: "POST",
    json: { thread_id: threadId },
    teamId,
  });
}

/**
 * Asks `ask` again, up to `tries` times with `wait` between, while the answer is
 * `message_not_found`: a test chat's messages are stored once its run has ended in the sandbox, a
 * few seconds after the answer shows, so Save as scenario right then found nothing (KOBE-1037).
 */
export async function untilMessageStored<T>(
  ask: () => Promise<ApiResult<T>>,
  {
    tries = 6,
    wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    waitMs = 1_500,
  }: {
    readonly tries?: number;
    readonly wait?: (ms: number) => Promise<unknown>;
    readonly waitMs?: number;
  } = {},
): Promise<ApiResult<T>> {
  let res = await ask();
  for (let n = 1; n < tries && !res.ok && res.error.code === "message_not_found"; n += 1) {
    await wait(waitMs);
    res = await ask();
  }
  return res;
}

export function estimateScenarios(
  teamId: string,
  agentId: string,
  target: ScenarioRunTarget,
): Promise<ApiResult<ScenarioEstimateView>> {
  return apiRequest(`${base(agentId)}/scenarios/estimate`, {
    method: "POST",
    json: runBody(target),
    teamId,
  });
}

/** Run what was estimated: the server refuses (`estimate_stale`) a draft that moved on. */
export function startScenarioRun(
  teamId: string,
  agentId: string,
  target: ScenarioRunTarget,
  estimated: ScenarioEstimateView,
): Promise<ApiResult<{ readonly scenarioRunId: string; readonly estimate: ScenarioEstimate }>> {
  return apiRequest(`${base(agentId)}/scenarios/runs`, {
    method: "POST",
    json: {
      ...runBody(target),
      estimated: { revision: estimated.revision, executions: estimated.estimate.executions },
    },
    teamId,
  });
}

export async function listScenarioRuns(
  teamId: string,
  agentId: string,
): Promise<ApiResult<readonly ScenarioRun[]>> {
  const res = await apiRequest<{ readonly runs: readonly ScenarioRun[] }>(
    `${base(agentId)}/scenarios/runs`,
    { teamId },
  );
  return res.ok ? { ...res, data: res.data.runs } : res;
}

export function getScenarioRun(
  teamId: string,
  agentId: string,
  runId: string,
): Promise<ApiResult<ScenarioRunDetail>> {
  return apiRequest(`${base(agentId)}/scenarios/runs/${enc(runId)}`, { teamId });
}

export function cancelScenarioRun(
  teamId: string,
  agentId: string,
  runId: string,
): Promise<ApiResult<unknown>> {
  return apiRequest(`${base(agentId)}/scenarios/runs/${enc(runId)}/cancel`, {
    method: "POST",
    teamId,
  });
}

/** A run still going (the builder polls it). */
export const runOpen = (status: ScenarioRunStatus) => status === "queued" || status === "running";

/** "≈ $X, ≈ N min · 4 runs" (AB-20), as the skill eval estimate reads. */
export function scenarioEstimateText(e: ScenarioEstimate): string {
  const runs = `${e.executions} ${e.executions === 1 ? "run" : "runs"}`;
  const cost =
    e.costUsd === null
      ? "cost unknown (unpriced model)"
      : `≈ $${e.costUsd < 0.01 ? e.costUsd.toFixed(4) : e.costUsd.toFixed(2)}`;
  const rough = e.basis === "suite_size" ? " (rough: no history on this model yet)" : "";
  return `${cost}, ≈ ${e.minutes} min · ${runs}${rough}`;
}

export type DryRunOutcome = "allowed" | "would_ask" | "refused" | "depends_on_arguments";

export interface DryRunResult {
  readonly agentId: string;
  readonly rev: number;
  readonly model: string;
  readonly approvalMode: string;
  readonly calls: readonly {
    readonly tool: string;
    readonly outcome: DryRunOutcome;
    readonly reason: string;
    readonly from: "model" | "asked";
  }[];
}

export const DRY_RUN_REQUEST_MAX = 4000;
export const DRY_RUN_TOOLS_MAX = 20;

/** The dry run (5.8): which tools the saved draft would call, each decided; nothing runs. */
export function dryRunAgent(
  teamId: string,
  agentId: string,
  request: string,
  tools: readonly string[],
): Promise<ApiResult<DryRunResult>> {
  return apiRequest(`${base(agentId)}/dry-run`, {
    method: "POST",
    json: { request, ...(tools.length > 0 ? { tools: [...tools] } : {}) },
    teamId,
  });
}
