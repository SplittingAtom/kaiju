"use client";

import type { AgentRosterTab, GalleryAgentMetrics, GalleryMetricsResponse } from "@kaiju/protocol";
import type { GalleryScore } from "../../lib/admin/api/agents";
import { listGalleryScores } from "../../lib/admin/api/team/agents";
import {
  getGalleryMetrics,
  listGalleryAgents,
  type GalleryAgentSummary,
} from "../../lib/admin/api/site/gallery";
import type { ApiResult } from "../../lib/api/client";
import { useResource, type ResourceState } from "../admin/use-resource";

/** No call: what a tab that doesn't need the list holds instead. */
const none = <T>(): Promise<ApiResult<readonly T[]>> =>
  Promise.resolve({ ok: true, status: 200, data: [] });

/** Site-wide usage per gallery agent (KOBE-891): loading, failed, or by agent id. */
export type GalleryMetricsState =
  | { readonly status: "loading" }
  | { readonly status: "error" }
  | {
      readonly status: "ready";
      readonly windowDays: number;
      readonly byId: ReadonlyMap<string, GalleryAgentMetrics>;
    };

function metricsState(
  state: ResourceState<GalleryMetricsResponse | null>,
): GalleryMetricsState | null {
  if (state.status === "loading") return { status: "loading" };
  if (state.status === "error") return { status: "error" };
  if (state.data === null) return null;
  return {
    status: "ready",
    windowDays: state.data.windowDays,
    byId: new Map(state.data.agents.map((a) => [a.agentId, a])),
  };
}

/**
 * What the Site tab adds to its rows (KOBE-570, AR12): every member sees the gallery's published
 * Orbit scores (KOBE-94); site admins also get the Gallery page's state per agent (Customized,
 * a newer repository version) from the Site console API, for Compare and Reset, and the
 * site-wide 30-day usage per gallery agent for the tiles (KOBE-891).
 */
export function useGalleryExtras(teamId: string, tab: AgentRosterTab, siteAdmin: boolean) {
  const onSite = tab === "site";
  const scores = useResource(() => (onSite ? listGalleryScores(teamId) : none<GalleryScore>()));
  const admin = useResource(() =>
    onSite && siteAdmin ? listGalleryAgents() : none<GalleryAgentSummary>(),
  );
  const metrics = useResource(() =>
    onSite && siteAdmin
      ? getGalleryMetrics()
      : Promise.resolve({ ok: true as const, status: 200, data: null }),
  );
  const byId: ReadonlyMap<string, GalleryAgentSummary> | null =
    onSite && siteAdmin && admin.state.status === "ready"
      ? new Map(admin.state.data.map((a) => [a.id, a]))
      : null;
  return {
    scores: onSite ? scores.state : null,
    gallery: byId,
    reloadGallery: admin.reload,
    metrics: onSite && siteAdmin ? metricsState(metrics.state) : null,
  };
}
