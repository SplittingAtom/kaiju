import type { SystemCheckContext, SystemCheckDef } from "../../checks.js";
import {
  docsAnchor,
  FAST_MS,
  plural,
  someOf,
  thresholdsOf,
  unknown,
  type Result,
} from "./common.js";
import {
  containers,
  containerStatuses,
  imageTag,
  isKaijuImage,
  lastEndedAt,
  podComponent,
  podPhase,
  restartCount,
  waitingReason,
} from "./pods.js";
import type { HealthMemory } from "./sources.js";
import { readFailure } from "./sources.js";

/**
 * Checks of Kaiju's own pods in the release namespace (KOBE-929, spec §4.1): `restarts`
 * (CrashLoopBackOff, restarts within the last hour) and `versions` (Kaiju's services on more than
 * one image tag for longer than a rollout takes).
 */

const NOT_VISIBLE = "Not visible to Kaiju";

export const restartsCheck: SystemCheckDef = {
  id: "restarts",
  title: "Service restarts",
  card: "compute",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("restarts"),
  threshold: ({ restarts: t }) =>
    `Problem: a pod in CrashLoopBackOff; warning: ${t.perHourYellow} restarts of one pod in an hour`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const cluster = ctx.cluster;
    if (cluster?.kube === undefined) return unknown(NOT_VISIBLE);
    let pods;
    try {
      pods = await cluster.kube.releasePods();
    } catch (err) {
      return unknown(readFailure(err, "Kaiju's pods"));
    }
    const live = pods.filter((p) => podPhase(p) === "Running" || podPhase(p) === "Pending");
    if (live.length === 0) return unknown("No Kaiju pods listed");
    const memory = cluster.memory;
    const now = ctx.now.getTime();
    const t = thresholdsOf(ctx).restarts;
    const crashing: string[] = [];
    const restarting: string[] = [];
    const seen = new Set<string>();
    let total = 0;
    for (const p of live) {
      let inHour = 0;
      for (const c of containerStatuses(p)) {
        const key = `${p.metadata.uid ?? p.metadata.name}/${String(c.name)}`;
        seen.add(key);
        inHour += memory.restartsInHour(key, restartCount(c), lastEndedAt(c), now);
        if (waitingReason(c) === "CrashLoopBackOff") crashing.push(podComponent(p));
      }
      total += inHour;
      if (inHour >= t.perHourYellow) restarting.push(podComponent(p));
    }
    memory.keepRestarts(seen);
    const value = `${total} in 1 h`;
    if (crashing.length > 0) {
      return { status: "red", label: `${someOf(crashing)} crash-looping`, value };
    }
    if (restarting.length > 0) {
      return { status: "yellow", label: `${someOf(restarting)} restarting often`, value };
    }
    return {
      status: "green",
      label:
        total === 0
          ? "No restarts in the last hour"
          : `${plural(total, "restart")} in the last hour`,
      value,
    };
  },
};

export const versionsCheck: SystemCheckDef = {
  id: "versions",
  title: "Service versions",
  card: "compute",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("versions"),
  threshold: ({ versions: t }) =>
    `Warning: Kaiju's services on mixed image tags for more than ${t.mixedMinutes} minutes`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const cluster = ctx.cluster;
    if (cluster?.kube === undefined) return unknown(NOT_VISIBLE);
    let pods;
    try {
      pods = await cluster.kube.releasePods();
    } catch (err) {
      return unknown(readFailure(err, "Kaiju's pods"));
    }
    const tags = new Map<string, Set<string>>();
    for (const p of pods) {
      if (podPhase(p) !== "Running" && podPhase(p) !== "Pending") continue;
      const owner = p.metadata.ownerReferences?.[0]?.kind;
      if (owner !== undefined && owner !== "ReplicaSet") continue; // Deployments' pods only
      for (const c of containers(p)) {
        if (typeof c.image !== "string" || !isKaijuImage(c.image)) continue;
        const tag = imageTag(c.image);
        tags.set(tag, (tags.get(tag) ?? new Set()).add(podComponent(p)));
      }
    }
    if (tags.size === 0) return unknown("No Kaiju images listed");
    const memory: HealthMemory = cluster.memory;
    const held = memory.heldFor("versions:mixed", tags.size > 1, ctx.now.getTime());
    if (tags.size === 1) {
      const [tag] = tags.keys();
      return { status: "green", label: "All services on one version", value: tag as string };
    }
    const value = `${tags.size} tags`;
    const minutes = thresholdsOf(ctx).versions.mixedMinutes;
    if ((held ?? 0) >= minutes * 60_000) {
      return {
        status: "yellow",
        label: `Services on ${tags.size} image tags for over ${minutes} minutes`,
        value,
      };
    }
    return { status: "green", label: "Upgrade rolling out", value };
  },
};
