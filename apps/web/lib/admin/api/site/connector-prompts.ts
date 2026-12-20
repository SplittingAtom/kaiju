/**
 * Site console: a connector's prompts (KOBE-988, MCP-6; `/v1/site/connectors/{id}/prompts`,
 * site.connectors.manage). The refresh lists and pins them by definition; a Site admin approves
 * or rejects each one by the hash of the definition they reviewed.
 */
import { apiRequest, type ApiResult } from "../../../api/client";

const BASE = "/v1/site/connectors";
const enc = encodeURIComponent;

export interface PromptDefinition {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments: readonly {
    readonly name: string;
    readonly title?: string;
    readonly description?: string;
    readonly required: boolean;
  }[];
}

/** `drifted`: approved, but the server changed it; offered nowhere until approved again. */
export type PromptState = "proposed" | "approved" | "drifted" | "rejected";

export interface ConnectorPromptReview {
  readonly name: string;
  readonly state: PromptState;
  readonly definition: PromptDefinition | null;
  readonly hash: string;
  readonly proposed: { readonly definition: PromptDefinition; readonly hash: string } | null;
  readonly reviewedAt: string | null;
  readonly listedAt: string;
}

export interface ConnectorPrompts {
  /** Why the last refresh did not list them (the stored ones stay), else null. */
  readonly skipped: string | null;
  readonly prompts: readonly ConnectorPromptReview[];
}

export const listSiteConnectorPrompts = (id: string): Promise<ApiResult<ConnectorPrompts>> =>
  apiRequest(`${BASE}/${enc(id)}/prompts`);

/** Approve or reject the definition shown (its hash); a changed one is refused as stale. */
export const reviewSiteConnectorPrompt = (
  id: string,
  review: { readonly name: string; readonly hash: string; readonly decision: "approve" | "reject" },
): Promise<ApiResult<{ readonly name: string; readonly state: PromptState }>> =>
  apiRequest(`${BASE}/${enc(id)}/prompts/review`, { method: "POST", json: review });

/** The definition waiting for review: a drifted prompt's live one, else the listed one. */
export function pendingDefinition(
  p: ConnectorPromptReview,
): { readonly definition: PromptDefinition; readonly hash: string } | null {
  if (p.state === "drifted") return p.proposed;
  if (p.state === "proposed" && p.definition !== null) {
    return { definition: p.definition, hash: p.hash };
  }
  return null;
}
