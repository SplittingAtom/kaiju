import { z } from "zod";
import { timestampSchema, uuidSchema } from "./common.js";

/**
 * Site-wide usage of gallery agents for the Agents page's Site tab (KOBE-891).
 *
 * REST (site admins only, `site.gallery.manage`; not team-scoped):
 * - `GET /v1/site/gallery/agents/metrics` → {@link galleryMetricsResponseSchema}
 *
 * Totals over every Workspace for the last {@link GALLERY_METRICS_WINDOW_DAYS} days: counts and
 * timestamps only. No Workspace names or ids, no thread or message content.
 */

/** The window the totals cover (`run_usage` keeps 90 days). */
export const GALLERY_METRICS_WINDOW_DAYS = 30;

const count = z.number().int().min(0);

export const galleryAgentMetricsSchema = z
  .object({
    agentId: uuidSchema,
    /** Runs of threads pinned to the agent in the window (test and skill-eval threads excluded). */
    runs: count,
    /** The newest of those runs; null when there was none. */
    lastRunAt: timestampSchema.nullable(),
    /** Input plus output tokens of the agent's attributed model calls in the window. */
    tokens: count,
    /** Workspaces with a run in the window or an active schedule of the agent. */
    workspaces: count,
    /** Schedules of the agent now, across Workspaces: active, and paused (any reason). */
    schedules: z.object({ active: count, paused: count }).strict(),
  })
  .strict();
export type GalleryAgentMetrics = z.infer<typeof galleryAgentMetricsSchema>;

export const galleryMetricsResponseSchema = z
  .object({
    windowDays: z.number().int().positive(),
    /** Start of the window. */
    since: timestampSchema,
    /** When the totals were computed (they are cached briefly). */
    generatedAt: timestampSchema,
    /** One entry per gallery agent, idle ones included. */
    agents: z.array(galleryAgentMetricsSchema),
  })
  .strict();
export type GalleryMetricsResponse = z.infer<typeof galleryMetricsResponseSchema>;
