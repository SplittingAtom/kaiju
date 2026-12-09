import { scanTeams, sql, VISIBLE_TEAM_STATES } from "@kaiju/db";
import type { SystemCheckContext, SystemCheckDef } from "../../checks.js";
import {
  docsAnchor,
  notConfigured,
  plural,
  SLOW_MS,
  FAST_MS,
  someOf,
  thresholdsOf,
  unknown,
  type Result,
} from "../compute/common.js";
import { readFailure, readTeams, withUnread } from "../compute/sources.js";
import type { KubeObject } from "../../../sandbox/manifests.js";

/**
 * Storage checks of SH-2 (KOBE-929, spec §4.2): `volume_loss` (KOBE-739's lost-volume record),
 * `longhorn` (degraded or faulted Longhorn volumes, when enabled) and `sandbox_evictions`
 * (Evicted events in team namespaces), plus `object_store` (the slow probe, `object-store.ts`).
 */

/** The default of `sandbox.volumeLoss.graceMinutes` (KOBE-739) when the server has none. */
export const DEFAULT_VOLUME_LOSS_GRACE_MINUTES = 30;

export const volumeLossCheck: SystemCheckDef = {
  id: "volume_loss",
  title: "Lost workspace volumes",
  card: "storage",
  intervalMs: FAST_MS,
  href: "/admin/site/teams",
  docs: docsAnchor("volume_loss"),
  threshold: () =>
    "Problem: a workspace volume lost with its node; warning: a volume's node not answering",
  async run(ctx: SystemCheckContext): Promise<Result> {
    const grace = ctx.cluster?.volumeLossGraceMinutes ?? DEFAULT_VOLUME_LOSS_GRACE_MINUTES;
    const cutoff = new Date(ctx.now.getTime() - grace * 60_000).toISOString();
    // Per Workspace under its RLS (sandboxes is a team table); one indexed-by-team count each.
    const rows = await scanTeams(ctx.db, "systemHealth", VISIBLE_TEAM_STATES, async (tx, team) => {
      const res = await tx.execute<{ lost: string | number; down: string | number }>(sql`
        SELECT count(*) FILTER (WHERE s.volume_lost_since <= ${cutoff}::timestamptz) AS lost,
               count(*) FILTER (WHERE s.volume_lost_since > ${cutoff}::timestamptz) AS down
          FROM sandboxes s
         WHERE s.team_id = ${team.id}::uuid AND s.volume_lost_since IS NOT NULL
           AND s.state <> 'destroyed'`);
      const r = res.rows[0];
      const lost = Number(r?.lost ?? 0);
      const down = Number(r?.down ?? 0);
      return lost + down > 0 ? { slug: team.slug, lost, down } : undefined;
    });
    const lost = rows.reduce((a, r) => a + r.lost, 0);
    const down = rows.reduce((a, r) => a + r.down, 0);
    const value = String(lost);
    if (lost > 0) {
      const where = someOf(rows.filter((r) => r.lost > 0).map((r) => r.slug));
      return {
        status: "red",
        label: `${plural(lost, "workspace volume")} lost in ${where}`,
        value,
      };
    }
    if (down > 0) {
      const where = someOf(rows.map((r) => r.slug));
      return {
        status: "yellow",
        label: `${plural(down, "workspace volume")} on a node not answering, in ${where}`,
        value,
      };
    }
    return { status: "green", label: "No lost workspace volumes", value };
  },
};

export const longhornCheck: SystemCheckDef = {
  id: "longhorn",
  title: "Longhorn volumes",
  card: "storage",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("longhorn"),
  threshold: () => "Problem: a volume faulted; warning: a volume degraded",
  async run(ctx: SystemCheckContext): Promise<Result> {
    const ns = ctx.cluster?.longhornNamespace;
    const kube = ctx.cluster?.kube;
    if (ns === undefined) {
      return notConfigured("Longhorn check off (systemHealth.longhorn.enabled)");
    }
    if (kube === undefined) return unknown("Not visible to Kaiju");
    let volumes: readonly KubeObject[];
    try {
      volumes = await kube.longhornVolumes(ns);
    } catch (err) {
      return unknown(readFailure(err, "Longhorn volumes"));
    }
    const robustness = (v: KubeObject) =>
      String((v.status as { robustness?: unknown } | undefined)?.robustness ?? "unknown");
    const faulted = volumes.filter((v) => robustness(v) === "faulted").length;
    const degraded = volumes.filter((v) => robustness(v) === "degraded").length;
    const value = `${volumes.length - faulted - degraded} of ${volumes.length} healthy`;
    if (faulted > 0) return { status: "red", label: `${plural(faulted, "volume")} faulted`, value };
    if (degraded > 0) {
      return { status: "yellow", label: `${plural(degraded, "volume")} degraded`, value };
    }
    if (volumes.length === 0) return { status: "green", label: "No Longhorn volumes" };
    return { status: "green", label: "No degraded or faulted volumes", value };
  },
};

/** Evicted events are counted back this far (events usually expire sooner: an hour by default). */
export const EVICTION_WINDOW_MS = 24 * 3_600_000;

const eventTime = (e: KubeObject): number | null => {
  const raw = e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp;
  if (typeof raw !== "string") return null;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? null : t;
};

export const sandboxEvictionsCheck: SystemCheckDef = {
  id: "sandbox_evictions",
  title: "Sandbox evictions",
  card: "storage",
  intervalMs: SLOW_MS,
  href: null,
  docs: docsAnchor("sandbox_evictions"),
  threshold: ({ sandbox_evictions: t }) =>
    `Problem: ${t.evictionsRed} sandbox pods evicted in 24 hours; warning: ${t.evictionsYellow}`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const kube = ctx.cluster?.kube;
    if (kube === undefined) return unknown("Not visible to Kaiju");
    const res = await readTeams<KubeObject>(kube, "events", (ns) => kube.events(ns));
    if (!res.ok) return unknown(res.reason);
    const since = ctx.now.getTime() - EVICTION_WINDOW_MS;
    const where: string[] = [];
    let n = 0;
    for (const { team, items } of res.teams) {
      for (const e of items) {
        if (e.reason !== "Evicted") continue;
        if ((eventTime(e) ?? 0) < since) continue;
        n++;
        where.push(team.slug);
      }
    }
    return withUnread(ctx, "sandbox_evictions", judgeEvictions(ctx, n, where), res.failed);
  },
};

function judgeEvictions(ctx: SystemCheckContext, n: number, where: readonly string[]): Result {
  const t = thresholdsOf(ctx).sandbox_evictions;
  const value = String(n);
  if (n === 0) return { status: "green", label: "No sandbox evictions recorded", value };
  const label = `${plural(n, "sandbox pod")} evicted in ${someOf(where)}`;
  if (n >= t.evictionsRed) return { status: "red", label, value };
  if (n >= t.evictionsYellow) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

const STEP_TEXT = {
  put: "Writing to the bucket failed",
  get: "Reading from the bucket failed",
  delete: "Deleting from the bucket failed",
} as const;

export const objectStoreCheck: SystemCheckDef = {
  id: "object_store",
  title: "Object storage",
  card: "storage",
  intervalMs: SLOW_MS,
  href: null,
  docs: docsAnchor("object_store"),
  threshold: ({ object_store: t }) =>
    `Problem: the probe (write, read back and delete an object) fails; warning: slower than ${t.slowMs / 1000} s`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const probe = ctx.cluster?.objectStore;
    if (probe === undefined) return notConfigured("Object storage not configured");
    const r = await probe.probe();
    const value = `${r.ms} ms`;
    if (!r.ok) {
      const label = r.denied ? `${STEP_TEXT[r.step]}: access denied` : STEP_TEXT[r.step];
      return { status: "red", label, value };
    }
    if (r.ms > thresholdsOf(ctx).object_store.slowMs) {
      return { status: "yellow", label: `Answering slowly (${(r.ms / 1000).toFixed(1)} s)`, value };
    }
    return { status: "green", label: "Bucket readable and writable", value };
  },
};
