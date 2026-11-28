/**
 * Console homes: "Needs your attention" (`/v1/admin/team/attention`, `/v1/admin/site/attention`,
 * KOBE-850). One entry per queue the caller may act on; the server leaves out the rest.
 */
import { apiRequest, type ApiResult } from "../../api/client";

export type AttentionCategory = "approval" | "attention";

export interface AttentionQueue {
  /** A queue kind; an unknown one (a newer server) still shows, with a generic label. */
  readonly kind: string;
  readonly category: AttentionCategory;
  readonly count: number;
  readonly oldestAt: string | null;
  readonly href: string;
}

export interface AttentionList {
  readonly queues: readonly AttentionQueue[];
}

export function getTeamAttention(teamId: string): Promise<ApiResult<AttentionList>> {
  return apiRequest<AttentionList>("/v1/admin/team/attention", { teamId });
}

export function getSiteAttention(): Promise<ApiResult<AttentionList>> {
  return apiRequest<AttentionList>("/v1/admin/site/attention");
}
