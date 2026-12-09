import type { SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";
import { readMemorySiteSettings } from "../../../memory/site-settings.js";
import {
  docsFor,
  duration,
  FAST_MS,
  notConfigured,
  plural,
  SLOW_MS,
  type Rated,
} from "../shared.js";
import { embedCalls, oldestDueSchedule, oldestPendingSync } from "./team-scans.js";

/** Embeddings, the scheduler and workspace sync (KOBE-930, spec §4.4), from their own records. */

const thresholdsOf = (t: SystemHealthThresholds | undefined) => t ?? DEFAULT_THRESHOLDS;

// --- embeddings ------------------------------------------------------------------------------

export type EmbeddingFacts =
  | { readonly configured: false }
  | { readonly configured: true; readonly calls: number; readonly failed: number };

export function rateEmbeddings(f: EmbeddingFacts, t: SystemHealthThresholds): Rated {
  if (!f.configured) return notConfigured("No embedding model set");
  if (f.calls === 0) return { status: "green", label: "No embedding calls in the last hour" };
  const value = `${f.failed} of ${f.calls}`;
  if (f.failed >= t.embeddings.failuresYellow) {
    return {
      status: "yellow",
      label: `${f.failed} of ${plural(f.calls, "embedding call")} failed in the last hour`,
      value,
    };
  }
  return {
    status: "green",
    label: `${plural(f.calls, "embedding call")} in the last hour, none failed`,
    value,
  };
}

export const embeddingsCheck: SystemCheckDef = {
  id: "embeddings",
  title: "Embeddings",
  card: "services",
  intervalMs: FAST_MS,
  href: "/admin/site/memory",
  docs: docsFor("embeddings"),
  threshold: ({ embeddings: e }) =>
    `Warning: ${plural(e.failuresYellow, "failed call")} in the last hour`,
  async run(ctx) {
    const settings = await readMemorySiteSettings(ctx.db);
    if (settings.embedding_model === null) {
      return rateEmbeddings({ configured: false }, thresholdsOf(ctx.thresholds));
    }
    const since = new Date(ctx.now.getTime() - 3_600_000);
    const counts = await embedCalls(ctx.db, since);
    return rateEmbeddings({ configured: true, ...counts }, thresholdsOf(ctx.thresholds));
  },
};

// --- scheduler and workspace sync: the oldest waiting item ----------------------------------

function rateWaiting(
  oldest: Date | null,
  now: Date,
  yellowMin: number,
  redMin: number,
  text: { none: string; some: (age: string) => string },
): Rated {
  if (oldest === null) return { status: "green", label: text.none };
  const ageMs = Math.max(0, now.getTime() - oldest.getTime());
  const value = duration(ageMs);
  const label = text.some(value);
  if (ageMs > redMin * 60_000) return { status: "red", label, value };
  if (ageMs > yellowMin * 60_000) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

export const rateScheduler = (oldest: Date | null, now: Date, t: SystemHealthThresholds): Rated =>
  rateWaiting(oldest, now, t.scheduler.overdueMinutesYellow, t.scheduler.overdueMinutesRed, {
    none: "No schedules due",
    some: (age) => `Oldest due schedule waiting ${age}`,
  });

export const schedulerCheck: SystemCheckDef = {
  id: "scheduler",
  title: "Scheduler",
  card: "services",
  intervalMs: FAST_MS,
  href: null,
  docs: docsFor("scheduler"),
  threshold: ({ scheduler: s }) =>
    `Problem: a due schedule not started for ${s.overdueMinutesRed} min; warning: ${s.overdueMinutesYellow} min`,
  run: async (ctx) =>
    rateScheduler(await oldestDueSchedule(ctx.db), ctx.now, thresholdsOf(ctx.thresholds)),
};

export const rateWorkspaceSync = (
  oldest: Date | null,
  now: Date,
  t: SystemHealthThresholds,
): Rated =>
  rateWaiting(
    oldest,
    now,
    t.workspace_sync.pendingMinutesYellow,
    t.workspace_sync.pendingMinutesRed,
    {
      none: "No uploads pending",
      some: (age) => `Oldest pending upload waiting ${age}`,
    },
  );

export const workspaceSyncCheck: SystemCheckDef = {
  id: "workspace_sync",
  title: "Workspace sync",
  card: "services",
  intervalMs: SLOW_MS,
  href: null,
  docs: docsFor("workspace_sync"),
  threshold: ({ workspace_sync: w }) =>
    `Problem: an upload pending for ${w.pendingMinutesRed} min; warning: ${w.pendingMinutesYellow} min`,
  run: async (ctx) =>
    rateWorkspaceSync(await oldestPendingSync(ctx.db), ctx.now, thresholdsOf(ctx.thresholds)),
};
