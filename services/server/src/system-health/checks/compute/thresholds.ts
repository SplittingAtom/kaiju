import { z } from "zod";

/**
 * Thresholds of the compute and storage checks (KOBE-929, SH-2; spec §4.1, §4.2), spread into
 * `DEFAULT_THRESHOLDS` and the override schema of `../../thresholds.ts` (decision D7: Helm values
 * `systemHealth.thresholds.<check>.<key>` only). A leaf module: it imports nothing of the
 * engine, so the engine can import it without a cycle.
 */
export const SH2_THRESHOLDS = {
  node_allocation: {
    /** Kaiju's requested CPU or memory share of a node's allocatable: yellow, then red. */
    requestedShareYellow: 0.85,
    requestedShareRed: 0.95,
  },
  restarts: {
    /** Container restarts of one Kaiju pod within the last hour: yellow. */
    perHourYellow: 3,
  },
  versions: {
    /** Kaiju services on mixed image tags for this many minutes: yellow (a stuck rollout). */
    mixedMinutes: 15,
  },
  sandbox_pods: {
    /** A sandbox pod Pending this many minutes counts as stuck. */
    pendingMinutes: 10,
    /** Failed or stuck sandbox pods: yellow, then red. */
    countYellow: 1,
    countRed: 5,
    /** Any sandbox pod Pending this many minutes: red. */
    stuckMinutesRed: 60,
  },
  sandbox_wakes: {
    /** Wakes failed because the sandbox pod ended (KOBE-636) in the last hour: yellow, then red. */
    failuresYellow: 1,
    failuresRed: 5,
  },
  warm_pool: {
    /** A warm pool below desired (yellow) or with none ready (red) for this many minutes. */
    belowMinutes: 10,
  },
  node_disk: {
    /** Root filesystem used share on any node (Prometheus): yellow, then red. */
    usedShareYellow: 0.8,
    usedShareRed: 0.9,
  },
  workspace_volumes: {
    /** Used share of any team volume (Prometheus kubelet volume stats): yellow, then red. */
    usedShareYellow: 0.85,
    usedShareRed: 0.95,
  },
  clock_skew: {
    /** Largest node clock offset (Prometheus node_exporter), seconds: yellow, then red. */
    offsetSecondsYellow: 0.5,
    offsetSecondsRed: 5,
  },
  object_store: {
    /** The probe (HEAD bucket, PUT, DELETE) slower than this is yellow. */
    slowMs: 5_000,
  },
  sandbox_evictions: {
    /** Sandbox pods evicted in team namespaces (events still kept): yellow, then red. */
    evictionsYellow: 1,
    evictionsRed: 10,
  },
} as const;

const share = z.number().gt(0).lte(1);
const count = z.number().int().positive();
const positive = z.number().positive();

export const SH2_OVERRIDE_SHAPE = {
  node_allocation: z
    .strictObject({ requestedShareYellow: share, requestedShareRed: share })
    .partial(),
  restarts: z.strictObject({ perHourYellow: count }).partial(),
  versions: z.strictObject({ mixedMinutes: positive }).partial(),
  sandbox_pods: z
    .strictObject({
      pendingMinutes: positive,
      countYellow: count,
      countRed: count,
      stuckMinutesRed: positive,
    })
    .partial(),
  sandbox_wakes: z.strictObject({ failuresYellow: count, failuresRed: count }).partial(),
  warm_pool: z.strictObject({ belowMinutes: positive }).partial(),
  node_disk: z.strictObject({ usedShareYellow: share, usedShareRed: share }).partial(),
  workspace_volumes: z.strictObject({ usedShareYellow: share, usedShareRed: share }).partial(),
  clock_skew: z
    .strictObject({ offsetSecondsYellow: positive, offsetSecondsRed: positive })
    .partial(),
  object_store: z.strictObject({ slowMs: count }).partial(),
  sandbox_evictions: z.strictObject({ evictionsYellow: count, evictionsRed: count }).partial(),
} as const;

/** Pairs that must stay ordered: [check, yellow key, red key]. */
export const SH2_ORDERED: readonly (readonly [string, string, string])[] = [
  ["node_allocation", "requestedShareYellow", "requestedShareRed"],
  ["sandbox_pods", "countYellow", "countRed"],
  ["sandbox_pods", "pendingMinutes", "stuckMinutesRed"],
  ["sandbox_wakes", "failuresYellow", "failuresRed"],
  ["node_disk", "usedShareYellow", "usedShareRed"],
  ["workspace_volumes", "usedShareYellow", "usedShareRed"],
  ["clock_skew", "offsetSecondsYellow", "offsetSecondsRed"],
  ["sandbox_evictions", "evictionsYellow", "evictionsRed"],
];
