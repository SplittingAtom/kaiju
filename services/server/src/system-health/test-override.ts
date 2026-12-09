import { eq, siteSettings, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { z } from "zod";
import { applyThresholdOverride, type SystemHealthThresholds } from "./thresholds.js";

/**
 * The test-only threshold override of the System health page (KOBE-931, ac-5): lets a browser spec
 * on a test install force a row to red and back without a Helm upgrade. Off unless the chart's
 * `systemHealth.testOverrides.enabled` is true (env `KAIJU_SYSTEM_HEALTH_TEST_OVERRIDES`); with it
 * off the routes answer 404 and the runner never reads the row, so on a real install the
 * thresholds come from Helm values only (decision D7).
 *
 * Safe by construction: it may only tighten or loosen thresholds the Helm override itself accepts
 * (same validation, yellow never past red), it expires on its own after at most
 * `TEST_OVERRIDE_MAX_MINUTES` (a spec that dies leaves no lasting red row), it is one
 * `site_settings` row that clearing deletes, and setting or clearing it is audited.
 */

export const TEST_OVERRIDE_KEY = "system_health.test_override";
export const TEST_OVERRIDE_MAX_MINUTES = 15;
export const TEST_OVERRIDE_DEFAULT_MINUTES = 10;

const stored = z.object({
  thresholds: z.record(z.string(), z.record(z.string(), z.number())),
  expiresAt: z.iso.datetime(),
});

export type StoredTestOverride = z.infer<typeof stored>;

/** The request body: the override object as the Helm value takes it, and how long it lasts. */
export const testOverrideInput = z.strictObject({
  thresholds: z.record(z.string().max(64), z.record(z.string().max(64), z.number())),
  minutes: z.number().int().min(1).max(TEST_OVERRIDE_MAX_MINUTES).optional(),
});

/** The checks an override names (they re-run at once when it is set or cleared). */
export const overrideChecks = (o: Pick<StoredTestOverride, "thresholds">): string[] =>
  Object.keys(o.thresholds).sort();

/** The stored override while it lasts; null when none, unreadable or expired. */
export async function readTestOverride(
  db: KaijuDb | KaijuTx,
  now: Date,
): Promise<StoredTestOverride | null> {
  const [row] = await db
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, TEST_OVERRIDE_KEY));
  if (row === undefined) return null;
  let json: unknown;
  try {
    json = JSON.parse(row.value);
  } catch {
    return null;
  }
  const parsed = stored.safeParse(json);
  if (!parsed.success) return null;
  return Date.parse(parsed.data.expiresAt) > now.getTime() ? parsed.data : null;
}

/**
 * Validates `thresholds` over the Helm thresholds in force (throws naming paths only) and stores
 * it until `now + minutes`. Returns what was stored.
 */
export async function writeTestOverride(
  db: KaijuDb | KaijuTx,
  helm: SystemHealthThresholds,
  input: z.infer<typeof testOverrideInput>,
  now: Date,
): Promise<StoredTestOverride> {
  applyThresholdOverride(helm, input.thresholds, "The test override");
  const minutes = input.minutes ?? TEST_OVERRIDE_DEFAULT_MINUTES;
  const value: StoredTestOverride = {
    thresholds: input.thresholds,
    expiresAt: new Date(now.getTime() + minutes * 60_000).toISOString(),
  };
  const text = JSON.stringify(value);
  await db
    .insert(siteSettings)
    .values({ key: TEST_OVERRIDE_KEY, value: text })
    .onConflictDoUpdate({ target: siteSettings.key, set: { value: text, updatedAt: now } });
  return value;
}

/** Removes the override; returns the one removed (null when none was in force). */
export async function clearTestOverride(
  db: KaijuDb | KaijuTx,
  now: Date,
): Promise<StoredTestOverride | null> {
  const before = await readTestOverride(db, now);
  await db.delete(siteSettings).where(eq(siteSettings.key, TEST_OVERRIDE_KEY));
  return before;
}

/**
 * The thresholds in force: Helm's, with the test override laid over them while it lasts (only
 * when `enabled`). An override that no longer fits Helm's thresholds (they changed since) is
 * ignored rather than failing the checks.
 */
export async function thresholdsInForce(
  db: KaijuDb,
  helm: SystemHealthThresholds,
  enabled: boolean,
  now: Date,
): Promise<SystemHealthThresholds> {
  if (!enabled) return helm;
  const o = await readTestOverride(db, now);
  if (o === null) return helm;
  try {
    return applyThresholdOverride(helm, o.thresholds, "The test override");
  } catch {
    return helm;
  }
}
