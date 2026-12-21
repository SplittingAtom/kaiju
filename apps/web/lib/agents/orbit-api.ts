/**
 * Orbit runs from the web (KOBE-1038, Agent builder 5.9, 5.15, AB-20): every Orbit run shows its
 * estimate (`≈ $X, ≈ N min`, charged to the member's budget in the current Workspace) and starts
 * only once the member confirms it (`confirmOrbit: true`). Publish… reads the estimate from the
 * publish plan (`orbit.estimate`); Run Orbit on vN reads it here.
 */
import { apiRequest, type ApiResult } from "../api/client";

const enc = encodeURIComponent;

/** The server's Orbit estimate (`services/server/src/agents/eval/estimate.ts`). */
export interface OrbitEstimate {
  /** Graded samples: the attack scenarios, the shared cases and the agent's scenarios. */
  readonly samples: number;
  /** The agent's own scenarios that run as a suite (those with an expected behaviour). */
  readonly scenarios: number;
  readonly cases: number;
  /** Null when the model has no catalog prices. */
  readonly costUsd: number | null;
  readonly minutes: number;
  readonly basis: "own_history" | "suite_size";
}

/** "≈ $0.12, ≈ 4 min", or "unpriced, ≈ 4 min" when the model has no prices. */
export function orbitEstimateText(e: Pick<OrbitEstimate, "costUsd" | "minutes">): string {
  const cost =
    e.costUsd === null
      ? "unpriced"
      : `≈ $${e.costUsd < 0.01 && e.costUsd > 0 ? "0.01" : e.costUsd.toFixed(2)}`;
  return `${cost}, ≈ ${e.minutes} min`;
}

/**
 * The estimate a 409 `orbit_confirm_required` carries (the request would start an Orbit run and
 * needs `confirmOrbit`), or null for any other answer. Needs `errorDetails` on the request.
 */
export function orbitConfirmEstimate(error: {
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;
}): OrbitEstimate | null {
  if (error.code !== "orbit_confirm_required") return null;
  const e = error.details?.estimate;
  return typeof e === "object" && e !== null && "minutes" in e ? (e as OrbitEstimate) : null;
}

/** Where the estimate comes from, in words. */
export function orbitEstimateBasis(e: Pick<OrbitEstimate, "basis">): string {
  return e.basis === "own_history"
    ? "From your recent Orbit runs on this model."
    : "From the size of the check at the model's prices (you have no recent Orbit runs on it).";
}

/** What a run of version `version` would cost, and whether it is needed at all. */
export interface VersionOrbitEstimate {
  readonly version: number;
  /** The version already clears today's minimum: no run is needed. */
  readonly cleared: boolean;
  /** The site can run Orbit (an evaluator is set up). */
  readonly available: boolean;
  readonly minimumScore: number;
  readonly estimate: OrbitEstimate | null;
}

export const getVersionOrbitEstimate = (
  teamId: string,
  agentId: string,
  version: number,
): Promise<ApiResult<VersionOrbitEstimate>> =>
  apiRequest(`/v1/agents/${enc(agentId)}/versions/${version}/orbit-estimate`, { teamId });

/** Run Orbit on vN, confirmed (202 with the eval); a refusal keeps its details (the estimate). */
export const runOrbitOnVersion = (
  teamId: string,
  agentId: string,
  version: number,
): Promise<ApiResult<{ readonly eval: { readonly id: string; readonly status: string } }>> =>
  apiRequest(`/v1/agents/${enc(agentId)}/versions/${version}/orbit`, {
    method: "POST",
    json: { confirmOrbit: true },
    teamId,
    errorDetails: true,
  });
