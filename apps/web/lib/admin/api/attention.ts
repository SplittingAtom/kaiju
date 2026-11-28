/**
 * Console homes: "Needs your attention" (`/v1/team/attention`, `/v1/site/attention`,
 * KOBE-850). One entry per queue the caller may act on; the server leaves out the rest.
 */
import { apiRequest, type ApiResult } from "../../api/client";

export type AttentionCategory = "approval" | "attention";

export interface AttentionQueue {
  /** A queue kind; an unknown one (a newer server) still shows, with a generic label. */
  readonly kind: string;
  readonly category: AttentionCategory;
  /** null when the server couldn't count this queue (`error`); the other queues still show. */
  readonly count: number | null;
  readonly oldestAt: string | null;
  /** The page that handles the queue; null when no page shows the detail. */
  readonly href: string | null;
  readonly error?: true;
}

export interface AttentionList {
  readonly queues: readonly AttentionQueue[];
}

export function getTeamAttention(teamId: string): Promise<ApiResult<AttentionList>> {
  return apiRequest<AttentionList>("/v1/team/attention", { teamId });
}

export function getSiteAttention(): Promise<ApiResult<AttentionList>> {
  return apiRequest<AttentionList>("/v1/site/attention");
}
