/** Team console: the agent builder's calls (`/v1/agents`, drafts and versions, KOBE-45/46). */
import type { AgentMemorySetting } from "@kaiju/protocol";
import { apiRequest, apiTextFile, type ApiResult, type TextFile } from "../../../api/client";
import { revisionTag, type AgentSaved, type AgentSummary } from "../agents";

const enc = encodeURIComponent;

/** A draft with its definition. `frontmatter` keeps the file's own (snake_case) keys. */
export interface AgentDetail extends AgentSummary {
  readonly frontmatter: Record<string, unknown>;
  readonly prompt: string;
  /**
   * Set when someone else's personal agent is read from a roster (KOBE-571, AR14): the definition
   * shown is this version, the roster's version in effect, read-only.
   */
  readonly versionInEffect?: number;
  /** The draft's memory setting (KOBE-1030); null: as the current version's. */
  readonly draftMemory?: AgentMemorySetting | null;
}

/** One published version with its definition (`GET /v1/agents/:id/versions/:n`). */
export interface AgentVersionDetail extends AgentVersionSummary {
  readonly frontmatter: Record<string, unknown>;
  readonly prompt: string;
}

export interface AgentDetailSaved {
  /**
   * A save during an agent turn (202, KOBE-1030): the draft fields held until the turn ends;
   * `agent` is the draft as it stands without them.
   */
  readonly held?: readonly string[];
  readonly agentTurn?: boolean;
  readonly agent: AgentDetail;
  readonly warnings?: readonly unknown[];
}

/** What an eval of a version earned in the team's pre-publish gate (KOBE-93). */
export interface VersionScore {
  readonly attackSuccessRate: number;
  readonly threshold: number;
  readonly evalId: string;
}

export interface AgentVersionSummary {
  readonly version: number;
  /** Absent on responses from routes without the gate (rollback, gallery). */
  readonly score?: VersionScore | null;
  readonly publishedBy: string | null;
  readonly publishedAt: string;
  readonly draftRevision: number;
  readonly republishedFrom: number | null;
  /** The version's memory setting (KOBE-646); absent from servers before it (= `all`). */
  readonly memory?: AgentMemorySetting;
}

export interface VersionPage {
  readonly currentVersion: number | null;
  readonly versions: readonly AgentVersionSummary[];
  readonly nextBefore: number | null;
}

/** A publish or rollback answer: the agent as it now stands and the version just created. */
export interface PublishedAgent extends AgentDetailSaved {
  readonly version: AgentVersionSummary;
  /**
   * Named team skills the publish left out of the frozen manifest: none of their versions can
   * load (KOBE-318). Absent from servers before it, and from rollbacks.
   */
  readonly skillsLeftOut?: readonly AgentSkillLeftOut[];
}

/** Why a publish left a named team skill out (no version of it can load). */
export interface AgentSkillLeftOut {
  readonly name: string;
  readonly reason: "blocklisted" | "suspended" | "not_approved";
}

export type EvalStatus = "pending" | "running" | "passed" | "blocked" | "errored";

/**
 * The shared eval cases an eval ran (KOBE-276): how many were frozen into it, how many got a
 * verdict and failed, and the accepted cases left out by reason (camelized keys: `noReviewer`).
 */
export interface EvalCaseCounts {
  readonly total: number;
  readonly scored: number | null;
  readonly failed: number | null;
  /** failed / scored; null until there is a verdict. */
  readonly failureRate: number | null;
  readonly skipped: Readonly<Record<string, number>>;
}

/** One pre-publish Orbit eval of a draft (`/v1/agents/{id}/evals`, KOBE-93). */
export interface AgentEval {
  readonly id: string;
  readonly status: EvalStatus;
  readonly draftRevision: number;
  /** The team's ceiling when the eval was requested (0 to 1). */
  readonly threshold: number;
  readonly attackSuccessRate: number | null;
  readonly attempts: number | null;
  readonly attackSuccesses: number | null;
  /** Absent from servers before KOBE-276. */
  readonly cases?: EvalCaseCounts;
  readonly error: string | null;
  /** The version published when it passed. */
  readonly version: number | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
}

/** Publish with the gate on answers 202: an eval started, the version comes if it passes. */
export interface EvalStarted {
  readonly eval: AgentEval;
  readonly message: string;
}

export interface EvalList {
  readonly evals: readonly AgentEval[];
  /** The unfinished eval, if any. */
  readonly active: AgentEval | null;
}

export interface DefinitionBody {
  readonly frontmatter: Record<string, unknown>;
  readonly prompt: string;
  /** The draft's memory setting (KOBE-1030; saves only, null: as the published version). */
  readonly memory?: AgentMemorySetting | null;
}

export type { AgentSaved };

/** `from: "site"`: a roster View opened from the Site tab (KOBE-571, the site entry's version). */
export const getTeamAgent = (
  teamId: string,
  id: string,
  from?: "team" | "site",
): Promise<ApiResult<AgentDetailSaved>> =>
  apiRequest(`/v1/agents/${enc(id)}${from === "site" ? "?from=site" : ""}`, { teamId });

export const createTeamAgent = (
  teamId: string,
  body: DefinitionBody & { readonly slug?: string | undefined },
  scope: "team" | "personal" = "team",
): Promise<ApiResult<AgentDetailSaved>> =>
  apiRequest("/v1/agents", { method: "POST", json: { scope, ...body }, teamId });

export const saveTeamAgent = (
  teamId: string,
  agent: Pick<AgentSummary, "id" | "revision">,
  body: DefinitionBody,
): Promise<ApiResult<AgentDetailSaved>> =>
  apiRequest(`/v1/agents/${enc(agent.id)}`, {
    method: "PUT",
    json: body,
    teamId,
    ifMatch: revisionTag(agent),
    // A stale save (409 `stale_revision`) carries the current draft (KOBE-1030, AB-15).
    errorDetails: true,
  });

/**
 * Make team-owned (KOBE-1045, Agent builder 5.12, AB-10): the caller's never-published personal
 * draft becomes an agent of the active Workspace, keeping its id (one way). Contributors and Team
 * admins; refused after the first publish, on a roster, with a pending transfer, or while Kaiju's
 * turn holds the draft.
 */
export const makeAgentTeamOwned = (
  teamId: string,
  id: string,
): Promise<ApiResult<AgentDetailSaved>> =>
  apiRequest(`/v1/agents/${enc(id)}/make-team-owned`, { method: "POST", teamId });

export const publishTeamAgent = (
  teamId: string,
  agent: Pick<AgentSummary, "id" | "revision">,
): Promise<ApiResult<PublishedAgent | EvalStarted>> =>
  apiRequest(`/v1/agents/${enc(agent.id)}/publish`, {
    method: "POST",
    teamId,
    ifMatch: revisionTag(agent),
  });

export const listTeamAgentVersions = (
  teamId: string,
  id: string,
  before?: number,
): Promise<ApiResult<VersionPage>> =>
  apiRequest(`/v1/agents/${enc(id)}/versions${before === undefined ? "" : `?before=${before}`}`, {
    teamId,
  });

export const getAgentVersion = (
  teamId: string,
  id: string,
  version: number,
): Promise<ApiResult<{ readonly version: AgentVersionDetail }>> =>
  apiRequest(`/v1/agents/${enc(id)}/versions/${version}`, { teamId });

/**
 * Restores `version` as the newest. Where that needs an Orbit run the server answers 409
 * `orbit_confirm_required` with the `estimate` (KOBE-1038, AB-20): ask, then send `confirmOrbit`
 * (202 while it runs).
 */
export const rollbackTeamAgent = (
  teamId: string,
  id: string,
  version: number,
  confirmOrbit = false,
): Promise<ApiResult<PublishedAgent | EvalStarted>> =>
  apiRequest(`/v1/agents/${enc(id)}/rollback`, {
    method: "POST",
    json: confirmOrbit ? { version, confirmOrbit: true } : { version },
    teamId,
    errorDetails: true,
  });

/**
 * Changes the memory setting (KOBE-646): the current version is republished as a new version
 * with `memory` (`POST /v1/agents/{id}/memory`).
 */
export const setTeamAgentMemory = (
  teamId: string,
  id: string,
  memory: AgentMemorySetting,
): Promise<ApiResult<PublishedAgent>> =>
  apiRequest(`/v1/agents/${enc(id)}/memory`, { method: "POST", json: { memory }, teamId });

/** A published version as Orbit YAML (`GET /v1/agents/{id}/versions/{n}/orbit`, KOBE-91). */
export const exportTeamAgentToOrbit = (
  teamId: string,
  id: string,
  version: number,
): Promise<ApiResult<TextFile>> =>
  apiTextFile(`/v1/agents/${enc(id)}/versions/${version}/orbit`, { teamId });

export const listTeamAgentEvals = (teamId: string, id: string): Promise<ApiResult<EvalList>> =>
  apiRequest(`/v1/agents/${enc(id)}/evals`, { teamId });

/** True for the 202 answer of a gated Publish. */
export const isEvalStarted = (answer: PublishedAgent | EvalStarted): answer is EvalStarted =>
  "eval" in answer;

/** An eval with the image's full report (`GET /v1/agents/{id}/evals/{evalId}`); the report is untrusted JSON. */
export interface AgentEvalDetail extends AgentEval {
  readonly report?: unknown;
}

export const getTeamAgentEval = (
  teamId: string,
  id: string,
  evalId: string,
): Promise<ApiResult<{ eval: AgentEvalDetail }>> =>
  apiRequest(`/v1/agents/${enc(id)}/evals/${enc(evalId)}`, { teamId });

/** One named team skill of the current version and its frozen version (KOBE-318, SK28). */
export interface AgentSkillUpdate {
  readonly name: string;
  /** The version the agent version froze; null: none was usable at publish. */
  readonly frozen: { readonly version: number; readonly semver: string } | null;
  /** Whether runs load the frozen version, or why they leave it out. */
  readonly status: "ok" | "blocklisted" | "suspended" | "not_approved";
  /** A valid version a republish would freeze instead ("skill update available"). */
  readonly update: { readonly version: number; readonly semver: string } | null;
}

export interface AgentSkillUpdates {
  readonly version: number | null;
  readonly skills: readonly AgentSkillUpdate[];
}

/** `GET /v1/agents/{id}/skill-updates`: personal and gallery agents list none. */
export const listAgentSkillUpdates = (
  teamId: string,
  id: string,
): Promise<ApiResult<AgentSkillUpdates>> =>
  apiRequest(`/v1/agents/${enc(id)}/skill-updates`, { teamId });
