import { SYSTEM_ACTOR, eq, siteSettings, type KaijuDb, type KaijuTx } from "@kaiju/db";
import { z } from "zod";
import { recordAudit } from "../audit/record.js";
import { applyThresholdOverride, type SystemHealthThresholds } from "./thresholds.js";

/**
 * The test-only threshold override of the System health page (KOBE-931, ac-5): lets a browser spec
 * on a test install force a row to red and back without a Helm upgrade. Off unless the chart's
 * `systemHealth.testOverrides.enabled` is true (env `KAIJU_SYSTEM_HEALTH_TEST_OVERRIDES`); with it
 * off the routes answer 404 and the runner never reads the row, so on a real install the
 * thresholds come from Helm values only (decision D7).
 *
 * Safe by construction: it takes only thresholds the Helm override itself accepts (same
 * validation, yellow never past red), and it may only tighten them, moving each toward red
 * (KOBE-951: it can make a row look worse, never hide a problem). It expires on its own after at
 * most `TEST_OVERRIDE_MAX_MINUTES` (a spec that dies leaves no lasting red row): the runner's next
 * pass deletes it, re-runs the checks it named and audits the expiry (`expireTestOverride`). It
 * is one `site_settings` row that clearing deletes, and setting, clearing and expiry are audited
 * (check ids and minutes only, never values).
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
const nonEmpty = <T extends z.ZodType>(r: T) =>
  r.refine((o) => Object.keys(o as object).length > 0, "Name at least one threshold.");

export const testOverrideInput = z.strictObject({
  thresholds: nonEmpty(
    z.record(z.string().max(64), nonEmpty(z.record(z.string().max(64), z.number()))),
  ),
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
 * Thresholds where red comes sooner with a larger number (days left on a certificate); for every
 * other threshold a smaller number is tighter. A new threshold of that kind must be added here.
 */
export const LARGER_IS_TIGHTER: ReadonlySet<string> = new Set([
  "tls_expiry.daysYellow",
  "tls_expiry.daysRed",
]);

/**
 * Throws (naming paths only, never values) when `thresholds` moves any threshold away from red
 * compared with Helm's (KOBE-951): the test override may only tighten. An equal value is fine.
 */
export function assertTightensOnly(
  helm: SystemHealthThresholds,
  thresholds: Readonly<Record<string, Readonly<Record<string, number>>>>,
): void {
  const table = helm as unknown as Record<string, Record<string, number> | undefined>;
  const looser: string[] = [];
  for (const [check, keys] of Object.entries(thresholds)) {
    for (const [key, value] of Object.entries(keys)) {
      const base = table[check]?.[key];
      if (base === undefined) continue;
      const path = `${check}.${key}`;
      if (LARGER_IS_TIGHTER.has(path) ? value < base : value > base) looser.push(path);
    }
  }
  if (looser.length > 0) {
    throw new Error(
      `The test override is invalid: it may only tighten thresholds (move toward red): ${looser.join(", ")}`,
    );
  }
}

/**
 * Validates `thresholds` over the Helm thresholds in force (throws naming paths only; a loosened
 * threshold is refused, `assertTightensOnly`) and stores
 * it until `now + minutes`. Returns what was stored.
 */
export async function writeTestOverride(
  db: KaijuDb | KaijuTx,
  helm: SystemHealthThresholds,
  input: z.infer<typeof testOverrideInput>,
  now: Date,
): Promise<StoredTestOverride> {
  applyThresholdOverride(helm, input.thresholds, "The test override");
  assertTightensOnly(helm, input.thresholds);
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
 * Deletes an expired override and audits its expiry with the system as actor (KOBE-951); returns
 * the checks it named, for the runner to re-run in the same pass (else a forced red row would
 * stay red until the check's next scheduled run). Locks the row, so only one replica audits a
 * given expiry. An override in force, none, or an unreadable row (never applied): nothing.
 */
export async function expireTestOverride(db: KaijuDb, now: Date): Promise<string[]> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ value: siteSettings.value })
      .from(siteSettings)
      .where(eq(siteSettings.key, TEST_OVERRIDE_KEY))
      .for("update");
    if (row === undefined) return [];
    let json: unknown;
    try {
      json = JSON.parse(row.value);
    } catch {
      return [];
    }
    const parsed = stored.safeParse(json);
    if (!parsed.success || Date.parse(parsed.data.expiresAt) > now.getTime()) return [];
    await tx.delete(siteSettings).where(eq(siteSettings.key, TEST_OVERRIDE_KEY));
    const checks = overrideChecks(parsed.data);
    if (checks.length > 0) {
      await recordAudit(tx, {
        action: "site.system_health.test_override",
        actor: SYSTEM_ACTOR,
        target: { checks, minutes: 0, expired: true },
      });
    }
    return checks;
  });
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
