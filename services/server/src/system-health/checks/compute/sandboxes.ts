import { sql } from "@kaiju/db";
import type { SystemCheckContext, SystemCheckDef } from "../../checks.js";
import {
  docsAnchor,
  FAST_MS,
  mapLimit,
  plural,
  someOf,
  thresholdsOf,
  unknown,
  type Result,
} from "./common.js";
import { createdAt, podPhase } from "./pods.js";
import { readFailure, TEAM_READ_CONCURRENCY, type TeamNamespace } from "./sources.js";
import type { KubeObject } from "../../../sandbox/manifests.js";

/**
 * Sandbox checks of SH-2 (KOBE-929, spec §4.1): `sandbox_pods` (failed or stuck pods in team
 * namespaces), `sandbox_wakes` (wakes that failed because the pod ended, KOBE-636, from the audit
 * log) and `warm_pool` (each team's warm pool ready vs desired, for longer than a start takes).
 * They name Workspaces (by slug): site admins see Workspaces already (spec §8).
 */

const NOT_VISIBLE = "Not visible to Kaiju";

async function perTeam<T>(
  ctx: SystemCheckContext,
  what: string,
  read: (ns: string) => Promise<readonly T[]>,
): Promise<
  | { ok: true; teams: { team: TeamNamespace; items: readonly T[] }[] }
  | { ok: false; reason: string }
> {
  const kube = ctx.cluster?.kube;
  if (kube === undefined) return { ok: false, reason: NOT_VISIBLE };
  try {
    const teams = await kube.teamNamespaces();
    const items = await mapLimit(teams, TEAM_READ_CONCURRENCY, (t) => read(t.namespace));
    return { ok: true, teams: teams.map((team, i) => ({ team, items: items[i] ?? [] })) };
  } catch (err) {
    return { ok: false, reason: readFailure(err, what) };
  }
}

export const sandboxPodsCheck: SystemCheckDef = {
  id: "sandbox_pods",
  title: "Sandbox pods",
  card: "compute",
  intervalMs: FAST_MS,
  href: "/admin/site/teams",
  docs: docsAnchor("sandbox_pods"),
  threshold: ({ sandbox_pods: t }) =>
    `Problem: ${t.countRed} pods failed or stuck, or one Pending over ${t.stuckMinutesRed} minutes; ` +
    `warning: ${t.countYellow} failed or Pending over ${t.pendingMinutes} minutes`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const kube = ctx.cluster?.kube;
    if (kube === undefined) return unknown(NOT_VISIBLE);
    const res = await perTeam<KubeObject>(ctx, "sandbox pods", (ns) => kube.teamPods(ns));
    if (!res.ok) return unknown(res.reason);
    const t = thresholdsOf(ctx).sandbox_pods;
    const now = ctx.now.getTime();
    let failed = 0;
    let stuck = 0;
    let longStuck = 0;
    const where: string[] = [];
    for (const { team, items } of res.teams) {
      for (const p of items) {
        const phase = podPhase(p);
        const age = now - (createdAt(p) ?? now);
        if (phase === "Failed") {
          failed++;
          where.push(team.slug);
        } else if (phase === "Pending" && age >= t.pendingMinutes * 60_000) {
          stuck++;
          if (age >= t.stuckMinutesRed * 60_000) longStuck++;
          where.push(team.slug);
        }
      }
    }
    const bad = failed + stuck;
    const value = String(bad);
    const parts = [
      failed > 0 ? `${failed} failed` : null,
      stuck > 0 ? `${stuck} stuck starting` : null,
    ]
      .filter(Boolean)
      .join(", ");
    if (bad === 0) return { status: "green", label: "No failed or stuck sandbox pods", value };
    const label = `${parts} in ${someOf(where)}`;
    if (bad >= t.countRed || longStuck > 0) return { status: "red", label, value };
    if (bad >= t.countYellow) return { status: "yellow", label, value };
    return { status: "green", label, value };
  },
};

/** The audit event a wake writes when the pod ended and its replacement failed (KOBE-636). */
export const POD_FAILED_CAUSE = "pod_failed";

export const sandboxWakesCheck: SystemCheckDef = {
  id: "sandbox_wakes",
  title: "Sandbox wakes",
  card: "compute",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("sandbox_wakes"),
  threshold: ({ sandbox_wakes: t }) =>
    `Problem: ${t.failuresRed} wakes failed in the last hour because the sandbox pod ended; ` +
    `warning: ${t.failuresYellow}`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const since = new Date(ctx.now.getTime() - 3_600_000).toISOString();
    // audit_log is a Site table (D6); `at` is indexed (audit_log_at_idx).
    const res = await ctx.db.execute<{ n: string | number }>(sql`
      SELECT count(*) AS n FROM audit_log
       WHERE at >= ${since}::timestamptz AND action = 'sandbox.wake_stalled'
         AND target->>'cause' = ${POD_FAILED_CAUSE}`);
    const n = Number(res.rows[0]?.n ?? 0);
    const t = thresholdsOf(ctx).sandbox_wakes;
    const value = String(n);
    if (n === 0) return { status: "green", label: "No failed wakes in the last hour", value };
    const label = `${plural(n, "wake")} failed in the last hour: the sandbox pod ended`;
    if (n >= t.failuresRed) return { status: "red", label, value };
    if (n >= t.failuresYellow) return { status: "yellow", label, value };
    return { status: "green", label, value };
  },
};

const num = (v: unknown): number => (typeof v === "number" && v >= 0 ? v : 0);

export const warmPoolCheck: SystemCheckDef = {
  id: "warm_pool",
  title: "Warm pools",
  card: "compute",
  intervalMs: FAST_MS,
  href: null,
  docs: docsAnchor("warm_pool"),
  threshold: ({ warm_pool: t }) =>
    `Problem: a warm pool with none ready for ${t.belowMinutes} minutes; ` +
    `warning: below desired for ${t.belowMinutes} minutes`,
  async run(ctx: SystemCheckContext): Promise<Result> {
    const cluster = ctx.cluster;
    const kube = cluster?.kube;
    if (cluster === undefined || kube === undefined) return unknown(NOT_VISIBLE);
    const res = await perTeam<KubeObject>(ctx, "warm pools", (ns) => kube.warmPools(ns));
    if (!res.ok) return unknown(res.reason);
    const limit = thresholdsOf(ctx).warm_pool.belowMinutes * 60_000;
    const now = ctx.now.getTime();
    const seen = new Set<string>();
    const empty: string[] = [];
    const short: string[] = [];
    let pools = 0;
    let ready = 0;
    let desired = 0;
    for (const { team, items } of res.teams) {
      for (const pool of items) {
        const want = num((pool.spec as { replicas?: unknown } | undefined)?.replicas);
        if (want === 0) continue;
        const have = num((pool.status as { readyReplicas?: unknown } | undefined)?.readyReplicas);
        pools++;
        ready += Math.min(have, want);
        desired += want;
        const key = `warm:${team.namespace}/${pool.metadata.name}`;
        seen.add(`${key}:zero`).add(`${key}:below`);
        const zero = cluster.memory.heldFor(`${key}:zero`, have === 0, now);
        const below = cluster.memory.heldFor(`${key}:below`, have < want, now);
        if (zero !== null && zero >= limit) empty.push(team.slug);
        else if (below !== null && below >= limit) short.push(team.slug);
      }
    }
    cluster.memory.keepOnly("warm:", seen);
    if (pools === 0) return { status: "green", label: "No warm pools configured" };
    const value = `${ready} of ${desired} ready`;
    if (empty.length > 0) {
      return { status: "red", label: `No warm sandbox ready in ${someOf(empty)}`, value };
    }
    if (short.length > 0) {
      return { status: "yellow", label: `Warm pool below desired in ${someOf(short)}`, value };
    }
    const state = ready === desired ? "full" : "filling";
    return { status: "green", label: `${plural(pools, "warm pool")} ${state}`, value };
  },
};
