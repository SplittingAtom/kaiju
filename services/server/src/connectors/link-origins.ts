import { z } from "zod";
import {
  and,
  connectors,
  eq,
  isNull,
  LINK_ORIGIN_MAX_LENGTH,
  LINK_ORIGIN_PATTERN,
  LINK_ORIGINS_MAX,
  sql,
  type KaijuDb,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";

/**
 * A connector's link allowlist (KOBE-656): the origins its MCP Apps may open with `ui/open-link`
 * without the member confirming. Site admins set it next to the template pins; each entry is
 * `https://host`, `https://*.host` (any subdomain) or either with a port, never a path. Entries
 * are trimmed, lowercased and de-duplicated; a trailing `/` is dropped.
 */
const ORIGIN = new RegExp(LINK_ORIGIN_PATTERN);

/** The body as sent (the documented shape); {@link setLinkOriginsSchema} also normalises. */
export const linkOriginsBodySchema = z.strictObject({
  origins: z.array(z.string().max(LINK_ORIGIN_MAX_LENGTH)).max(LINK_ORIGINS_MAX),
});

export const setLinkOriginsSchema = z.strictObject({
  origins: z
    .array(
      z
        .string()
        .max(LINK_ORIGIN_MAX_LENGTH)
        .transform((s) => s.trim().toLowerCase().replace(/\/$/, ""))
        .refine((s) => ORIGIN.test(s)),
    )
    .max(LINK_ORIGINS_MAX),
});
export type SetLinkOriginsInput = z.infer<typeof setLinkOriginsSchema>;

export const LINK_ORIGINS_INVALID = `Send origins: at most ${LINK_ORIGINS_MAX} entries, each https://host, https://*.host (any subdomain) or either with a :port, no path.`;

/** Replaces the list; audited (site event) only when it changes. Undefined: no such connector. */
export async function setLinkOrigins(
  db: KaijuDb,
  connectorId: string,
  input: SetLinkOriginsInput,
): Promise<readonly string[] | undefined> {
  const origins = [...new Set(input.origins)];
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ name: connectors.name, origins: connectors.linkOrigins })
      .from(connectors)
      .where(
        and(
          eq(connectors.id, connectorId),
          isNull(connectors.deletedAt),
          isNull(connectors.builtin),
        ),
      )
      .for("update");
    if (!row) return undefined;
    const same =
      row.origins.length === origins.length && row.origins.every((o, i) => o === origins[i]);
    if (!same) {
      await tx
        .update(connectors)
        .set({ linkOrigins: origins, updatedAt: sql`now()` })
        .where(eq(connectors.id, connectorId));
      await recordAudit(tx, {
        action: "mcp.connector.link_origins_set",
        target: { connectorId, name: row.name, origins },
      });
    }
    return origins;
  });
}
