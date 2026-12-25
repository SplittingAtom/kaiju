import { z } from "zod";
import { sql, type KaijuTx } from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * KOBE-1119 (RS-1, CR-6): the most decoded content mcp-proxy passes on for one connector resource
 * read, a Site setting in MiB (default 4). A Site admin may raise or lower it between 1 MiB and
 * the chart's hard ceiling (`KAIJU_MCP_RESOURCE_READ_CEILING_MIB`, default 16, at most 64); a
 * stored value above a lowered ceiling counts as the ceiling. The proxy checks the answer, not a
 * listing's `size` hint.
 */
export const RESOURCE_READ_MAX_KEY = "mcp.resource_read_max_mib";
export const RESOURCE_READ_DEFAULT_MIB = 4;
export const RESOURCE_READ_MIN_MIB = 1;
/** The ceiling's own upper bound (config.ts); the setting's schema bound, checked again at write. */
export const RESOURCE_READ_CEILING_LIMIT_MIB = 64;
export const MIB = 1024 * 1024;

export const resourceReadMaxMibSchema = z
  .number()
  .int()
  .min(RESOURCE_READ_MIN_MIB)
  .max(RESOURCE_READ_CEILING_LIMIT_MIB);

type Reader = Pick<KaijuTx, "execute">;

/** The setting in force, in MiB, never above `ceilingMib`; a missing or bad row is the default. */
export async function readResourceReadMaxMib(db: Reader, ceilingMib: number): Promise<number> {
  const res = await db.execute<{ value: string }>(sql`
    SELECT value FROM public.site_settings WHERE key = ${RESOURCE_READ_MAX_KEY}`);
  const parsed = resourceReadMaxMibSchema.safeParse(Number(res.rows[0]?.value));
  return Math.min(parsed.success ? parsed.data : RESOURCE_READ_DEFAULT_MIB, ceilingMib);
}

/** Stores the setting and audits it (`site.settings.updated`) when it changed. */
export async function storeResourceReadMaxMib(
  tx: KaijuTx,
  mib: number,
  ceilingMib: number,
): Promise<void> {
  const previous = await readResourceReadMaxMib(tx, ceilingMib);
  if (previous === mib) return;
  await tx.execute(sql`
    INSERT INTO public.site_settings (key, value) VALUES (${RESOURCE_READ_MAX_KEY}, ${String(mib)})
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`);
  await recordAudit(tx, {
    action: "site.settings.updated",
    target: { setting: "mcp_resource_read_max_mib", value: mib, previous },
  });
}
