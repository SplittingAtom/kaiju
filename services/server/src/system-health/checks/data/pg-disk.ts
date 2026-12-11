import type { SystemCheckContext, SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, percent, type SystemHealthThresholds } from "../../thresholds.js";
import {
  NOT_CONFIGURED,
  PROM_REASON,
  type PromQueryParams,
  type PromResult,
} from "../storage/prometheus.js";
import { docsFor, FAST_MS, notConfigured, type Rated } from "../shared.js";

/**
 * The database volume's fill (KOBE-966): Prometheus' kubelet volume stats of the chart's
 * CloudNativePG cluster (data and WAL claims), or of the claim `systemHealth.postgresVolume` names
 * for an external Postgres running in the cluster. A full volume stops every write (Postgres
 * PANICs on a failed WAL write), so it warns well before. Without Prometheus or a known volume it
 * is not configured; a managed Postgres outside the cluster is watched by its provider.
 */

const NOT_SET_UP = "Set systemHealth.postgresVolume, or use the bundled CloudNativePG";

export function ratePgDisk(res: PromResult, t: SystemHealthThresholds): Rated {
  if (!res.ok) {
    const label = PROM_REASON[res.reason];
    return res.reason === "not_configured" ? notConfigured(label) : { status: "unknown", label };
  }
  if (res.samples.length === 0) {
    return { status: "unknown", label: "Prometheus has no metrics for the database volume" };
  }
  const top = Math.max(...res.samples.map((s) => s.value));
  const value = percent(top);
  const label = `Database volume ${value} used`;
  if (top >= t.pg_disk.usedShareRed) return { status: "red", label, value };
  if (top >= t.pg_disk.usedShareYellow) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

function paramsOf(ctx: SystemCheckContext): PromQueryParams | undefined {
  const v = ctx.pgVolume;
  if (v === undefined) return undefined;
  return v.cluster !== undefined
    ? { ns: v.namespace, cluster: v.cluster }
    : { ns: v.namespace, claim: v.claim };
}

export const pgDiskCheck: SystemCheckDef = {
  id: "pg_disk",
  title: "Database disk",
  card: "database",
  intervalMs: FAST_MS,
  href: null,
  docs: docsFor("pg_disk"),
  threshold: ({ pg_disk: d }) =>
    `Problem: the database volume ${percent(d.usedShareRed)} full; warning: ${percent(d.usedShareYellow)}`,
  run: async (ctx) => {
    const params = paramsOf(ctx);
    if (params === undefined) return notConfigured(NOT_SET_UP);
    const prom = ctx.cluster?.prometheus ?? NOT_CONFIGURED;
    return ratePgDisk(await prom.query("pgVolume", params), ctx.thresholds ?? DEFAULT_THRESHOLDS);
  },
};
