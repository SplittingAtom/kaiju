import { z } from "zod";
import {
  ELICITATION_TIMEOUT_DEFAULT_MINUTES,
  ELICITATION_TIMEOUT_MAX_MINUTES,
  ELICITATION_TIMEOUT_MIN_MINUTES,
} from "@kaiju/protocol";
import { sql, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";

/**
 * KOBE-986 (EL-4): how long a connector's input request waits for the member, a Site setting in
 * Site console > System settings (minutes, 1-30, default 10). The call's own shorter time left
 * wins (planElicitation).
 */
export const ELICITATION_TIMEOUT_KEY = "mcp.elicitation_timeout_minutes";

export const elicitationTimeoutMinutesSchema = z
  .number()
  .int()
  .min(ELICITATION_TIMEOUT_MIN_MINUTES)
  .max(ELICITATION_TIMEOUT_MAX_MINUTES);

type Reader = Pick<KaijuTx, "execute">;

/** The setting in force; a missing or malformed row counts as the default. */
export async function readElicitationTimeoutMinutes(db: Reader): Promise<number> {
  const res = await db.execute<{ value: string }>(sql`
    SELECT value FROM public.site_settings WHERE key = ${ELICITATION_TIMEOUT_KEY}`);
  const parsed = elicitationTimeoutMinutesSchema.safeParse(Number(res.rows[0]?.value));
  return parsed.success ? parsed.data : ELICITATION_TIMEOUT_DEFAULT_MINUTES;
}

/** Stores the setting and audits it (`site.settings.updated`) when it changed. */
export async function storeElicitationTimeoutMinutes(tx: KaijuTx, minutes: number): Promise<void> {
  const previous = await readElicitationTimeoutMinutes(tx);
  if (previous === minutes) return;
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${ELICITATION_TIMEOUT_KEY}, ${String(minutes)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  await recordAudit(tx, {
    action: "site.settings.updated",
    target: { setting: "mcp_elicitation_timeout_minutes", value: minutes, previous },
  });
}
