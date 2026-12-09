import type { SystemCheckDef } from "../../checks.js";
import { DEFAULT_THRESHOLDS, type SystemHealthThresholds } from "../../thresholds.js";
import {
  docsFor,
  duration,
  FAST_MS,
  notConfigured,
  plural,
  SLOW_MS,
  type Rated,
} from "../shared.js";
import type { CnpgBackup, CnpgCluster, CnpgResult } from "./cnpg-reader.js";

/**
 * Replicas and backups of the chart's CloudNativePG cluster (KOBE-930, spec §4.3). An external
 * Postgres or CNPG reads turned off (no CNPG source) is not configured (KOBE-948), never green;
 * a cluster Kaiju cannot read is unknown.
 */

const NOT_SET_UP = "External Postgres or CNPG reads off";
const NOT_VISIBLE = "Not visible to Kaiju";

/**
 * No reader: not configured when CNPG reads are not set up (external Postgres, or
 * `systemHealth.cnpg` off); unknown when they are but Kaiju has no Kubernetes access to read them.
 */
const noReader = (expected: boolean): Rated =>
  expected ? { status: "unknown", label: NOT_VISIBLE } : notConfigured(NOT_SET_UP);

function unavailable(reason: string): Rated {
  switch (reason) {
    case "forbidden":
      return { status: "unknown", label: "Kaiju has no permission to read the database cluster" };
    case "not_found":
    case "no_metrics_api":
      return { status: "unknown", label: "Database cluster not found" };
    default:
      return { status: "unknown", label: "Couldn't read the database cluster" };
  }
}

export function rateReplication(r: CnpgResult<CnpgCluster> | undefined, expected = false): Rated {
  if (r === undefined) return noReader(expected);
  if (!r.available) return unavailable(r.reason);
  const { instances, readyInstances } = r.value;
  const value = `${readyInstances} of ${instances}`;
  const label = `${readyInstances} of ${plural(instances, "instance")} ready`;
  if (readyInstances === 0) return { status: "red", label, value };
  // Every replica down while more than one instance is configured: only the primary is left.
  if (instances > 1 && readyInstances === 1) return { status: "red", label, value };
  if (readyInstances < instances) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

export const pgReplicationCheck: SystemCheckDef = {
  id: "pg_replication",
  title: "Database replicas",
  card: "database",
  intervalMs: FAST_MS,
  href: null,
  docs: docsFor("pg_replication"),
  threshold: () =>
    "Problem: no replica ready when more than one instance is set; warning: fewer ready than set",
  run: async (ctx) => rateReplication(await ctx.cnpg?.cluster(), ctx.cnpgExpected === true),
};

export function rateBackups(
  r: CnpgResult<readonly CnpgBackup[]> | undefined,
  now: Date,
  t: SystemHealthThresholds,
  expected = false,
): Rated {
  if (r === undefined) return noReader(expected);
  if (!r.available) return unavailable(r.reason);
  const finished = r.value.filter((b) => b.phase === "completed" || b.phase === "failed");
  const last = finished[0];
  const lastOk = r.value.find((b) => b.phase === "completed" && b.at !== null);
  if (last === undefined || lastOk?.at == null) {
    return last?.phase === "failed"
      ? { status: "red", label: "Last backup failed; none completed" }
      : { status: "yellow", label: "No completed backup yet" };
  }
  const ageMs = now.getTime() - lastOk.at.getTime();
  const value = duration(ageMs);
  if (last.phase === "failed") {
    return { status: "red", label: `Last backup failed; last completed ${value} ago`, value };
  }
  const label = `Last backup completed ${value} ago`;
  const hours = ageMs / 3_600_000;
  if (hours > t.backup_age.hoursRed) return { status: "red", label, value };
  if (hours > t.backup_age.hoursYellow) return { status: "yellow", label, value };
  return { status: "green", label, value };
}

export const backupAgeCheck: SystemCheckDef = {
  id: "backup_age",
  title: "Database backups",
  card: "database",
  intervalMs: SLOW_MS,
  href: "/admin/site/backup",
  docs: docsFor("backup_age"),
  threshold: ({ backup_age: b }) =>
    `Problem: last backup failed or none completed in ${b.hoursRed} h; warning: none in ${b.hoursYellow} h`,
  run: async (ctx) =>
    rateBackups(
      await ctx.cnpg?.backups(),
      ctx.now,
      ctx.thresholds ?? DEFAULT_THRESHOLDS,
      ctx.cnpgExpected === true,
    ),
};
