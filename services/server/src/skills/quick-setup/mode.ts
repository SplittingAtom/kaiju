import {
  readSkillsSetupMode,
  SKILLS_SETUP_MODE_DAYS,
  SKILLS_SETUP_MODE_KEY,
  sql,
  SYSTEM_ACTOR,
  type KaijuDb,
  type KaijuTx,
  type SkillsSetupMode,
} from "@kaiju/db";
import { recordAudit } from "../../audit/record.js";

/**
 * Setup mode (KOBE-993, QS-7): a Site setting that lets Site admins use Skills QuickSetup. Turning
 * it on stores when it ends, 7 days later; turning it on again restarts the 7 days. Once the end
 * has passed it counts as off everywhere (`readSkillsSetupMode`), and the first read after that
 * removes the setting and audits that it ran out (system actor), once.
 */

export interface SetupModeView {
  readonly on: boolean;
  readonly until: string | null;
}

const view = (mode: SkillsSetupMode): SetupModeView => ({
  on: mode.on,
  until: mode.on && mode.until ? mode.until.toISOString() : null,
});

/** Setup mode now; switches off (audited once) a Setup mode whose 7 days ran out. */
export async function currentSetupMode(db: KaijuDb | KaijuTx): Promise<SetupModeView> {
  const mode = await readSkillsSetupMode(db);
  if (mode.on || mode.until === null) return view(mode);
  await expireSetupMode(db);
  return { on: false, until: null };
}

/** Removes a run-out Setup mode and audits it; nothing when another reader did it first. */
export async function expireSetupMode(db: KaijuDb | KaijuTx): Promise<boolean> {
  return db.transaction(async (tx) => {
    const removed = await tx.execute(sql`
      DELETE FROM public.site_settings
       WHERE key = ${SKILLS_SETUP_MODE_KEY}
         AND (value !~ '^\\d{4}-\\d{2}-\\d{2}T' OR value::timestamptz <= now())
      RETURNING key`);
    if (removed.rows.length === 0) return false;
    await recordAudit(tx, {
      action: "quick_setup.mode_changed",
      actor: SYSTEM_ACTOR,
      target: { on: false, until: null, expired: true },
    });
    return true;
  });
}

/** Turns Setup mode on (for 7 days from now) or off, audited; off when off is a no-op. */
export async function storeSetupMode(tx: KaijuTx, on: boolean): Promise<void> {
  if (!on) {
    const removed = await tx.execute(sql`
      DELETE FROM public.site_settings WHERE key = ${SKILLS_SETUP_MODE_KEY} RETURNING key`);
    if (removed.rows.length === 0) return;
    await recordAudit(tx, {
      action: "quick_setup.mode_changed",
      target: { on: false, until: null },
    });
    return;
  }
  const res = await tx.execute<{ until: string | Date }>(sql`
    INSERT INTO public.site_settings (key, value)
    VALUES (${SKILLS_SETUP_MODE_KEY},
      to_char((now() + make_interval(days => ${SKILLS_SETUP_MODE_DAYS})) AT TIME ZONE 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
    RETURNING value AS until`);
  const until = new Date(String(res.rows[0]?.until)).toISOString();
  await recordAudit(tx, { action: "quick_setup.mode_changed", target: { on: true, until } });
}
