import type { SystemCheckContext, SystemCheckDef } from "../../checks.js";
import { percent } from "../../thresholds.js";
import {
  docsAnchor,
  FAST_MS,
  notConfigured,
  plural,
  someOf,
  thresholdsOf,
  unknown,
  type Result,
} from "../compute/common.js";
import { podPhase, createdAt } from "../compute/pods.js";
import { readTeams, withUnread, type TeamNamespace } from "../compute/sources.js";
import type { KubeObject } from "../../../sandbox/manifests.js";
import { NOT_CONFIGURED, PROM_REASON, type PromFailure, type PromResult } from "./prometheus.js";

/**
 * The checks that read Prometheus (KOBE-929, spec §4.2, §4.4, §4.5, §5.2): `node_disk`,
 * `workspace_volumes`, `clock_skew` and `metrics_scrape`. Without Prometheus they answer not
 * configured (KOBE-948), and when it cannot be read unknown, with the reason; except `node_disk`,
 * which still turns red from the nodes' DiskPressure condition (decision D1), and
 * `workspace_volumes`, which still reports Pending volumes. Labels never name a scrape instance (a
 * host and port).
 */

const promOf = (ctx: SystemCheckContext) => ctx.cluster?.prometheus ?? NOT_CONFIGURED;

/** A failed query's answer: not configured when no Prometheus URL is set, else unknown. */
function promFailure(reason: PromFailure, suffix = ""): Result {
  const label = `${PROM_REASON[reason]}${suffix}`;
  return reason === "not_configured" ? notConfigured(label) : unknown(label);
}

export const nodeDiskCheck: SystemCheckDef = {
  id: "node_disk",
  title: "Node disks",
  card: "storage",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("node_disk"),
  threshold: ({ node_disk: t }) =>
    `Problem: a node's root disk ${percent(t.usedShareRed)} full; warning: ` +
    `${percent(t.usedShareYellow)} (without Prometheus: a node reporting disk pressure)`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const res = await promOf(ctx).query("nodeDisk");
    if (!res.ok) return diskPressureFallback(ctx, promFailure(res.reason));
    if (res.samples.length === 0) {
      return diskPressureFallback(ctx, unknown("Prometheus has no node disk metrics"));
    }
    const t = thresholdsOf(ctx).node_disk;
    const shares = res.samples.map((s) => s.value);
    const top = Math.max(...shares);
    const value = percent(top);
    const count = (limit: number) => shares.filter((v) => v >= limit).length;
    const nodes = plural(shares.length, "node");
    if (count(t.usedShareRed) > 0) {
      return {
        status: "red",
        label: `${count(t.usedShareRed)} of ${nodes} nearly out of disk`,
        value,
      };
    }
    if (count(t.usedShareYellow) > 0) {
      return {
        status: "yellow",
        label: `${count(t.usedShareYellow)} of ${nodes} filling up`,
        value,
      };
    }
    return { status: "green", label: `Fullest node disk ${value} used`, value };
  },
};

/** D1: without Prometheus only the kubelet's DiskPressure condition says anything. */
async function diskPressureFallback(ctx: SystemCheckContext, otherwise: Result): Promise<Result> {
  const res = ctx.metrics ? await ctx.metrics.nodeStatus() : undefined;
  if (res?.available) {
    const low = res.nodes.filter((n) => n.diskPressure).length;
    if (low > 0)
      return { status: "red", label: `${plural(low, "node")} low on disk (disk pressure)` };
  }
  return otherwise;
}

/** A workspace volume Pending longer than this is reported (a new volume binds within seconds). */
export const PVC_PENDING_MINUTES = 10;

export const workspaceVolumesCheck: SystemCheckDef = {
  id: "workspace_volumes",
  title: "Workspace volumes",
  card: "storage",
  intervalMs: FAST_MS,
  href: "/admin/site/teams",
  docs: docsAnchor("workspace_volumes"),
  threshold: ({ workspace_volumes: t }) =>
    `Problem: a volume ${percent(t.usedShareRed)} full; warning: ${percent(t.usedShareYellow)}, ` +
    `or a volume Pending over ${PVC_PENDING_MINUTES} minutes`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const kube = ctx.cluster?.kube;
    if (kube === undefined) return unknown("Not visible to Kaiju");
    const read = await readTeams<KubeObject>(kube, "workspace volumes", (ns) => kube.pvcs(ns));
    if (!read.ok) return unknown(read.reason);
    const now = ctx.now.getTime();
    const pending = read.teams
      .filter(({ items }) =>
        items.some(
          (c) =>
            podPhase(c) === "Pending" &&
            now - (createdAt(c) ?? now) >= PVC_PENDING_MINUTES * 60_000,
        ),
      )
      .map(({ team }) => team);
    const teams = [...read.teams.map(({ team }) => team), ...read.failed];
    // Filtered to team namespaces in PromQL (KOBE-950), and again here by the listed ones.
    const res = await promOf(ctx).query("volumes", { prefix: kube.teamNamespacePrefix });
    return withUnread(
      ctx,
      "workspace_volumes",
      judgeVolumes(ctx, teams, pending, res),
      read.failed,
    );
  },
};

function judgeVolumes(
  ctx: SystemCheckContext,
  teams: readonly TeamNamespace[],
  pending: readonly TeamNamespace[],
  res: PromResult,
): Result {
  const slugOf = new Map(teams.map((t) => [t.namespace, t.slug]));
  const t = thresholdsOf(ctx).workspace_volumes;
  const usage = res.ok
    ? res.samples.flatMap((s) => {
        const slug = slugOf.get(s.labels.namespace ?? "");
        return slug === undefined ? [] : [{ slug, share: s.value }];
      })
    : [];
  const over = (limit: number) => usage.filter((u) => u.share >= limit).map((u) => u.slug);
  const top = usage.length > 0 ? Math.max(...usage.map((u) => u.share)) : undefined;
  const value = top === undefined ? undefined : percent(top);
  const withValue = (r: Result): Result => (value === undefined ? r : { ...r, value });
  if (over(t.usedShareRed).length > 0) {
    return withValue({
      status: "red",
      label: `Volumes nearly full in ${someOf(over(t.usedShareRed))}`,
    });
  }
  if (over(t.usedShareYellow).length > 0) {
    return withValue({
      status: "yellow",
      label: `Volumes filling up in ${someOf(over(t.usedShareYellow))}`,
    });
  }
  if (pending.length > 0) {
    return withValue({
      status: "yellow",
      label: `Volumes stuck Pending in ${someOf(pending.map((p) => p.slug))}`,
    });
  }
  if (!res.ok) return promFailure(res.reason, "; no volume Pending");
  if (top === undefined) {
    return teams.length === 0
      ? { status: "green", label: "No Workspace volumes yet" }
      : unknown("Prometheus has no volume metrics for Workspaces");
  }
  return withValue({ status: "green", label: `Fullest workspace volume ${value} used` });
}

export const clockSkewCheck: SystemCheckDef = {
  id: "clock_skew",
  title: "Node clocks",
  card: "security",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("clock_skew"),
  threshold: ({ clock_skew: t }) =>
    `Problem: a node clock off by more than ${t.offsetSecondsRed} s; warning: ${t.offsetSecondsYellow} s`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const res = await promOf(ctx).query("clockSkew");
    if (!res.ok) return promFailure(res.reason);
    const sample = res.samples[0];
    if (sample === undefined) return unknown("Prometheus has no clock metrics");
    const t = thresholdsOf(ctx).clock_skew;
    const s = sample.value;
    const value = s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(1)} s`;
    if (s > t.offsetSecondsRed)
      return { status: "red", label: `Node clocks off by up to ${value}`, value };
    if (s > t.offsetSecondsYellow) {
      return { status: "yellow", label: `Node clocks off by up to ${value}`, value };
    }
    return { status: "green", label: "Node clocks in step", value };
  },
};

export const metricsScrapeCheck: SystemCheckDef = {
  id: "metrics_scrape",
  title: "Metrics scraping",
  card: "services",
  intervalMs: FAST_MS,
  href: "/admin/site/observability",
  docs: docsAnchor("metrics_scrape"),
  threshold: () => "Warning: a Kaiju scrape target down",
  async run(ctx: SystemCheckContext): Promise<Result> {
    const ns = ctx.cluster?.releaseNamespace;
    if (ns === undefined) return unknown("Not visible to Kaiju");
    const res = await promOf(ctx).query("scrape", { ns });
    if (!res.ok) return promFailure(res.reason);
    const total = res.samples.length;
    if (total === 0) return unknown("Prometheus scrapes no Kaiju targets");
    const down = res.samples.filter((s) => s.value === 0).length;
    const value = `${total - down} of ${total} up`;
    if (down > 0) {
      return { status: "yellow", label: `${down} of ${plural(total, "Kaiju target")} down`, value };
    }
    return { status: "green", label: `All ${plural(total, "Kaiju target")} up`, value };
  },
};
