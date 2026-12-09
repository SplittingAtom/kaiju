import { z } from "zod";
import { SH2_ORDERED, SH2_OVERRIDE_SHAPE, SH2_THRESHOLDS } from "./checks/compute/thresholds.js";
import {
  SH3_DEFAULT_THRESHOLDS,
  SH3_ORDERED,
  SH3_OVERRIDE_SHAPE,
} from "./checks/sh3-thresholds.js";

/**
 * System health thresholds (KOBE-928, spec §4, decision D7): defaults here, overridden only by
 * Helm values `systemHealth.thresholds.<check>.<key>`, which the chart passes to the server as one
 * JSON env (`KAIJU_SYSTEM_HEALTH_THRESHOLDS`). The override is validated at startup: an unknown
 * check or key, a wrong type or a yellow limit past its red one fails the start. The page shows
 * the thresholds in force (each check's `threshold` text reads them from here).
 *
 * Adding a check with thresholds (SH-2, SH-3): add its defaults to `DEFAULT_THRESHOLDS` and its
 * zod shape to `OVERRIDE_SHAPE`; the chart's schema takes any `<check>.<key>` number, so the chart
 * needs no change.
 */

export const DEFAULT_THRESHOLDS = {
  ...SH2_THRESHOLDS,
  ...SH3_DEFAULT_THRESHOLDS,
  postgres: {
    /** A round trip slower than this is yellow. */
    slowMs: 1_000,
  },
  model_providers: {
    /** Share of the last hour's model calls failed at the provider: yellow, then red. */
    errorShareYellow: 0.1,
    errorShareRed: 0.5,
    /** Fewer calls than this say nothing about the providers. */
    minCalls: 5,
    /** Provider settings not applied after this many minutes, with no error recorded: yellow. */
    gatewayBehindMinutes: 10,
  },
  background_jobs: {
    /** No success in this many intervals: yellow. */
    missedIntervalsYellow: 2,
    /** No success in this many intervals: red. */
    missedIntervalsRed: 3,
    /** This many failed passes in a row: red. */
    failuresInRowRed: 3,
  },
} as const;

type Widen<T> = { -readonly [K in keyof T]: { -readonly [P in keyof T[K]]: number } };
export type SystemHealthThresholds = Widen<typeof DEFAULT_THRESHOLDS>;

const positive = z.number().positive();
const share = z.number().gt(0).lte(1);
const count = z.number().int().positive();

const OVERRIDE_SHAPE = {
  ...SH2_OVERRIDE_SHAPE,
  ...SH3_OVERRIDE_SHAPE,
  postgres: z.strictObject({ slowMs: count }).partial(),
  model_providers: z
    .strictObject({
      errorShareYellow: share,
      errorShareRed: share,
      minCalls: count,
      gatewayBehindMinutes: positive,
    })
    .partial(),
  background_jobs: z
    .strictObject({
      missedIntervalsYellow: positive,
      missedIntervalsRed: positive,
      failuresInRowRed: count,
    })
    .partial(),
} as const;

const overrideSchema = z.strictObject(OVERRIDE_SHAPE).partial();

/** Pairs that must stay ordered: [check, yellow key, red key]. */
const ORDERED: readonly (readonly [string, string, string])[] = [
  ...SH2_ORDERED,
  ...SH3_ORDERED,
  ["model_providers", "errorShareYellow", "errorShareRed"],
  ["background_jobs", "missedIntervalsYellow", "missedIntervalsRed"],
];

/**
 * The thresholds in force: the defaults with the JSON override (unset or empty: defaults only).
 * Throws with the offending paths only (never the values) when the override is invalid.
 */
export function parseThresholds(json: string | undefined): SystemHealthThresholds {
  const defaults = structuredClone(DEFAULT_THRESHOLDS) as unknown as SystemHealthThresholds;
  if (json === undefined || json.trim() === "") return defaults;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("KAIJU_SYSTEM_HEALTH_THRESHOLDS is not valid JSON");
  }
  return applyThresholdOverride(defaults, raw, "KAIJU_SYSTEM_HEALTH_THRESHOLDS");
}

/**
 * `base` with an override object laid over it (a new object; `base` is not changed), validated as
 * the Helm override is: unknown checks or keys, wrong types and a yellow limit past its red one
 * throw, naming paths only. Also used by the test-only override of KOBE-931 (`test-override.ts`).
 */
export function applyThresholdOverride(
  base: SystemHealthThresholds,
  raw: unknown,
  what = "The thresholds override",
): SystemHealthThresholds {
  const parsed = overrideSchema.safeParse(raw);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new Error(`${what} is invalid: ${paths.join("; ")}`);
  }
  const merged = structuredClone(base);
  const table = merged as unknown as Record<string, Record<string, number>>;
  for (const [check, keys] of Object.entries(parsed.data)) {
    for (const [key, value] of Object.entries(keys ?? {})) {
      if (value !== undefined) (table[check] as Record<string, number>)[key] = value;
    }
  }
  for (const [check, yellow, red] of ORDERED) {
    const t = table[check] as Record<string, number>;
    if ((t[yellow] as number) > (t[red] as number)) {
      throw new Error(`${what} is invalid: ${check}.${yellow} must not exceed ${check}.${red}`);
    }
  }
  return merged;
}

/** A share as a whole percentage ("10 %"). */
export const percent = (share: number): string => `${Math.round(share * 100)} %`;
