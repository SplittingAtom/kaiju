import {
  AGENT_QUESTION_WAIT_DEFAULT_MINUTES,
  agentQuestionWaitMinutesSchema,
} from "@kaiju/protocol";
import { sql, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * KOBE-1169 (AU-3): how long an agent's question (`ask_user`) waits for the member, the Site
 * setting **Agent question wait** in Site console > System settings (minutes, 1-60, default 30).
 * Separate from the connector input timeout (KOBE-986). The field in the UI is AU-E's.
 */
export const AGENT_QUESTION_WAIT_KEY = "agent_questions.wait_minutes";

type Reader = Pick<KaijuTx, "execute">;

/** The setting in force; a missing or malformed row counts as the default. */
export async function readAgentQuestionWaitMinutes(db: Reader): Promise<number> {
  const res = await db.execute<{ value: string }>(sql`
    SELECT value FROM public.site_settings WHERE key = ${AGENT_QUESTION_WAIT_KEY}`);
  const parsed = agentQuestionWaitMinutesSchema.safeParse(Number(res.rows[0]?.value));
  return parsed.success ? parsed.data : AGENT_QUESTION_WAIT_DEFAULT_MINUTES;
}

/** Stores the setting and audits it (`site.settings.updated`) when it changed. */
export async function storeAgentQuestionWaitMinutes(tx: KaijuTx, minutes: number): Promise<void> {
  const value = agentQuestionWaitMinutesSchema.parse(minutes);
  const previous = await readAgentQuestionWaitMinutes(tx);
  if (previous === value) return;
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${AGENT_QUESTION_WAIT_KEY}, ${String(value)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  await recordAudit(tx, {
    action: "site.settings.updated",
    target: { setting: "agent_question_wait_minutes", value, previous },
  });
}
