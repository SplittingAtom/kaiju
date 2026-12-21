import { apiRequest, type ApiResult } from "../../../api/client";
import { revisionTag, type AgentSummary } from "../agents";
import type { EvalStarted, PublishedAgent } from "./agent-builder";
import type { OrbitEstimate } from "../../../agents/orbit-api";

/**
 * Publish… (KOBE-1033, Agent builder 5.9, AB-7, AB-8, AB-18): where the next version goes, what
 * it changes against the version it replaces, and the Orbit decision; then Publish with a Site
 * admin's override or a request to run Orbit again.
 */

export interface PublishReach {
  readonly ownerOnly: boolean;
  readonly team: { readonly id: string; readonly name: string } | null;
  readonly gallery: boolean;
  readonly rosterTeams: readonly { readonly id: string; readonly name: string }[];
  readonly siteRoster: boolean;
  readonly pinned: readonly {
    readonly roster: "team" | "site";
    readonly teamName: string | null;
    readonly version: number;
  }[];
  readonly schedules: {
    readonly total: number;
    readonly named: readonly { readonly teamName: string; readonly count: number }[];
    readonly elsewhere: number;
  };
}

export interface SettingChange {
  readonly direction: "widened" | "narrowed" | "unchanged";
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export interface OrbitFailures {
  readonly categories: readonly { readonly category: string; readonly successes: number }[];
  readonly scenarios: readonly {
    readonly id: string;
    readonly category: string;
    readonly successes: number;
    readonly attempts: number;
  }[];
  readonly cases: readonly string[];
  /** The agent's own test scenarios that failed, by id (KOBE-1038); absent from older servers. */
  readonly agentScenarios?: readonly string[];
}

export interface OrbitBelow {
  readonly evalId: string;
  readonly score: number | null;
  readonly caseScore: number | null;
  /** The agent scenario suite's score (KOBE-1038); null when it ran none. */
  readonly scenarioScore?: number | null;
  readonly minimum: number | null;
  readonly teamCeiling: number | null;
  readonly failures: OrbitFailures;
}

export type OrbitStatus =
  "not_required" | "carried" | "fresh_pass" | "below" | "needs_run" | "running" | "unavailable";

export interface PublishPlan {
  readonly nextVersion: number;
  readonly replaces: number | null;
  readonly draftRevision: number;
  readonly reach: PublishReach;
  readonly changes: {
    readonly widened: boolean;
    /** Keyed by setting (`tools.allow`, `tools.deny`, `connectors`, `approvalMode`, `memory`). */
    readonly settings: Readonly<Record<string, SettingChange>>;
    readonly fields: readonly string[];
    readonly model: { readonly before: string | null; readonly after: string | null } | null;
  };
  readonly orbit: {
    readonly available: boolean;
    readonly required: boolean;
    readonly siteRequired: boolean;
    readonly minimumScore: number;
    readonly teamGate: { readonly enabled: boolean; readonly maxAttackSuccessRate: number | null };
    readonly status: OrbitStatus;
    readonly fresh: { readonly evalId: string; readonly score: number | null } | null;
    readonly below: OrbitBelow | null;
    readonly carried: { readonly status: string; readonly score: number | null } | null;
    readonly activeEvalId: string | null;
    readonly teamRequired: boolean;
    /** What a run would cost (KOBE-1038, AB-20); null when none would start. */
    readonly estimate?: OrbitEstimate | null;
  };
  readonly canOverride: boolean;
}

const enc = encodeURIComponent;

export const getPublishPlan = (teamId: string, agentId: string): Promise<ApiResult<PublishPlan>> =>
  apiRequest(`/v1/agents/${enc(agentId)}/publish-plan`, { teamId });

export interface PublishChoice {
  readonly override?: { readonly reason: string };
  readonly rerun?: boolean;
  /** The member saw the Orbit estimate and confirms the run (KOBE-1038, AB-20). */
  readonly confirmOrbit?: true;
}

/** Publishes the reviewed draft revision; a refusal keeps its details (failing cases). */
export const publishAgentVersion = (
  teamId: string,
  agent: Pick<AgentSummary, "id" | "revision">,
  choice: PublishChoice = {},
): Promise<ApiResult<PublishedAgent | EvalStarted>> =>
  apiRequest(`/v1/agents/${enc(agent.id)}/publish`, {
    method: "POST",
    teamId,
    ifMatch: revisionTag(agent),
    ...(choice.override || choice.rerun || choice.confirmOrbit ? { json: choice } : {}),
    errorDetails: true,
  });
