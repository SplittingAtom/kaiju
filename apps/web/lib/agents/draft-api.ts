import type { AgentMemorySetting } from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../api/client";
import type { AgentDetail } from "../admin/api/team/agent-builder";
import { revisionTag, type AgentSummary } from "../admin/api/agents";
import { GALLERY_PATH } from "../admin/api/site/gallery";

const enc = encodeURIComponent;

/**
 * Agent draft revisions, Undo, held changes and pending widenings (KOBE-1030's routes, used by
 * the shared editor, KOBE-1031; spec docs/specs/agent-builder.md 5.2, 5.5). Team and personal
 * agents live under `/v1/agents` with the active team; gallery agents under the site console.
 */
export interface DraftTarget {
  /** `/v1/agents/<id>` or `/v1/site/gallery/agents/<id>`. */
  readonly base: string;
  /** The active team (team and personal agents); absent for a gallery agent. */
  readonly teamId?: string | undefined;
}

export const teamDraftTarget = (teamId: string, agentId: string): DraftTarget => ({
  base: `/v1/agents/${enc(agentId)}`,
  teamId,
});

export const galleryDraftTarget = (agentId: string): DraftTarget => ({
  base: `${GALLERY_PATH}/${enc(agentId)}`,
});

const opts = (t: DraftTarget) => (t.teamId === undefined ? {} : { teamId: t.teamId });

/** The settings an agent's chat edit may widen; each waits for a member's Confirm (5.5). */
export const WIDENING_SETTINGS = [
  "tools.allow",
  "tools.deny",
  "connectors",
  "approval_mode",
  "memory",
] as const;
export type WideningSetting = (typeof WIDENING_SETTINGS)[number];

export interface SettingChange {
  readonly direction: "widened" | "narrowed" | "unchanged";
  /** Entries or connectors added, or the new level. */
  readonly added: readonly string[];
  /** Entries or connectors removed, or the old level. */
  readonly removed: readonly string[];
  /** Allowed tools only: tools the change newly permits. */
  readonly granted?: readonly string[] | undefined;
}

export interface RevisionAuthor {
  readonly kind: "member" | "agent";
  readonly userId: string;
  /** The member's name (for an agent: whose agent it was). */
  readonly name: string | null;
}

export interface AgentDraftRevision {
  readonly rev: number;
  readonly author: RevisionAuthor;
  readonly runId: string | null;
  readonly summary: string;
  /** Draft field names it changed (`name`, `tools.allow`, `prompt`, `memory`, …). */
  readonly fields: readonly string[];
  readonly at: string;
  readonly restoredFrom: number | null;
  readonly squashed: number;
}

/** A member edit waiting for an agent turn (`queued`) or an agent's proposal (`widening`). */
export interface HeldChange {
  readonly field: string;
  readonly kind: "queued" | "widening";
  readonly value: unknown;
  readonly removed: boolean;
  readonly author: { readonly userId: string; readonly name: string | null };
  readonly runId: string | null;
  /** A widening's classification of the setting it changes. */
  readonly classification: SettingChange | null;
  readonly at: string;
}

export interface AgentDraftRevisions {
  readonly agent: AgentDetail;
  readonly agentTurn: boolean;
  /** Newest first. */
  readonly revisions: readonly AgentDraftRevision[];
  readonly held: readonly HeldChange[];
}

/** One revision's whole state. */
export interface AgentDraftState {
  readonly rev: number;
  readonly frontmatter: Readonly<Record<string, unknown>>;
  readonly prompt: string;
  /** Null: as the current version's setting. */
  readonly memory: AgentMemorySetting | null;
}

export const listAgentDraftRevisions = (t: DraftTarget): Promise<ApiResult<AgentDraftRevisions>> =>
  apiRequest(`${t.base}/draft/revisions`, opts(t));

export const readAgentDraftRevision = (
  t: DraftTarget,
  rev: number,
): Promise<ApiResult<AgentDraftState>> => apiRequest(`${t.base}/draft/revisions/${rev}`, opts(t));

export interface PutBack {
  readonly restoredFrom: number;
  readonly agent: AgentDetail;
}

/** One step back as a new revision; refused (409 `stale_revision`) when the draft moved on. */
export const undoAgentDraft = (
  t: DraftTarget,
  agent: Pick<AgentSummary, "revision">,
): Promise<ApiResult<PutBack>> =>
  apiRequest(`${t.base}/draft/undo`, {
    method: "POST",
    ifMatch: revisionTag(agent),
    errorDetails: true,
    ...opts(t),
  });

export const restoreAgentDraftRevision = (
  t: DraftTarget,
  agent: Pick<AgentSummary, "revision">,
  rev: number,
): Promise<ApiResult<PutBack>> =>
  apiRequest(`${t.base}/draft/revisions/${rev}/restore`, {
    method: "POST",
    ifMatch: revisionTag(agent),
    errorDetails: true,
    ...opts(t),
  });

/** Applies (`confirm`) or drops (`dismiss`) an agent's pending widening of one setting. */
export const decideWidening = (
  t: DraftTarget,
  agent: Pick<AgentSummary, "revision">,
  setting: WideningSetting,
  decision: "confirm" | "dismiss",
): Promise<ApiResult<{ readonly agent: AgentDetail }>> =>
  apiRequest(`${t.base}/draft/held/${enc(setting)}/${decision}`, {
    method: "POST",
    ...(decision === "confirm" ? { ifMatch: revisionTag(agent) } : {}),
    errorDetails: true,
    ...opts(t),
  });

/** The live stream's URL (EventSource cannot send the team header: it goes in the query). */
export const agentDraftChangesUrl = (t: DraftTarget): string =>
  `${t.base}/draft/changes${t.teamId === undefined ? "" : `?team=${enc(t.teamId)}`}`;

/** The current draft a stale write answered with (409 `stale_revision`, AB-15), if any. */
export function staleDraft(error: {
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}): AgentDetail | null {
  if (error.code !== "stale_revision") return null;
  const agent = error.details?.["agent"];
  return typeof agent === "object" && agent !== null ? (agent as AgentDetail) : null;
}
