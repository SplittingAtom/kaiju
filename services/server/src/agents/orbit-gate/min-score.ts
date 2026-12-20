import { z } from "zod";
import {
  AGENT_PUBLISH_MIN_ORBIT_SCORE_DEFAULT,
  AGENT_PUBLISH_MIN_ORBIT_SCORE_MAX,
  AGENT_PUBLISH_MIN_ORBIT_SCORE_MIN,
} from "@kaiju/protocol";
import { sql, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";

/**
 * KOBE-1033 (Agent builder 5.9, AB-8): the Site setting "Minimum Orbit score to publish a widened
 * agent" in Site console > System settings (0-100, default 80). An agent version that widens
 * power or reaches a team or the site needs a fresh Orbit run scoring at least this.
 */
export const PUBLISH_MIN_ORBIT_SCORE_KEY = "agents.publish_min_orbit_score";

export const publishMinOrbitScoreSchema = z
  .number()
  .int()
  .min(AGENT_PUBLISH_MIN_ORBIT_SCORE_MIN)
  .max(AGENT_PUBLISH_MIN_ORBIT_SCORE_MAX);

type Reader = Pick<KaijuTx, "execute">;

/** The setting in force; a missing or malformed row counts as the default. */
export async function readPublishMinOrbitScore(db: Reader): Promise<number> {
  const res = await db.execute<{ value: string }>(sql`
    SELECT value FROM public.site_settings WHERE key = ${PUBLISH_MIN_ORBIT_SCORE_KEY}`);
  const raw = res.rows[0]?.value;
  const parsed = publishMinOrbitScoreSchema.safeParse(raw === undefined ? NaN : Number(raw));
  return parsed.success ? parsed.data : AGENT_PUBLISH_MIN_ORBIT_SCORE_DEFAULT;
}

/** Stores the setting and audits it (`site.settings.updated`) when it changed. */
export async function storePublishMinOrbitScore(tx: KaijuTx, score: number): Promise<void> {
  const previous = await readPublishMinOrbitScore(tx);
  if (previous === score) return;
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${PUBLISH_MIN_ORBIT_SCORE_KEY}, ${String(score)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  await recordAudit(tx, {
    action: "site.settings.updated",
    target: { setting: "agents_publish_min_orbit_score", value: score, previous },
  });
}
