import { createHash } from "node:crypto";
import { sql, type KaijuTx } from "@kaiju/db";
import {
  CONTEXT_STARTERS_CACHE_TTL_MS,
  contextStarterChipSchema,
  type ContextStarterChip,
} from "@kaiju/protocol";

/**
 * The context-aware starters cache (KOBE-1001, spec smart-starters 7.3 "Cache", CS-8): one answer
 * per member and key for 24 h, in the team table `context_starter_cache` (replicas agree, a reload
 * keeps it, retention and deletion plans reach it). Every read and write names the acting member:
 * never across members. The row holds the generated chips and the key only.
 */

export interface CacheKeyInput {
  readonly userId: string;
  /** The agent's id, or null for the one a new conversation starts with. */
  readonly agentId: string | null;
  /** The agent's tool and skill names (a changed tool set is another key). */
  readonly abilities: readonly string[];
  readonly model: string;
  /** Each artifact's version: content hash, or a connector object's schema hash. */
  readonly versions: readonly string[];
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * The key: SHA-256 over the member, the agent (or `default`), a hash of its tool and skill names,
 * the model alias and the artifacts' versions in sorted order (the same set added in another order
 * hits). The sample is not in it (CS-8: changed rows with the same schema may serve a 24 h chip).
 */
export function cacheKey(input: CacheKeyInput): string {
  return sha256(
    JSON.stringify([
      "context_starters/1",
      input.userId,
      input.agentId ?? "default",
      sha256(JSON.stringify([...input.abilities].sort())),
      input.model,
      [...input.versions].sort(),
    ]),
  );
}

/** A connector object's schema version: its connector, reference, kind, column names and types. */
export function schemaVersion(
  connectorId: string,
  objectKind: string,
  ref: string,
  columns: readonly { readonly name: string; readonly type: string }[],
): string {
  return sha256(
    JSON.stringify([connectorId, objectKind, ref, columns.map((c) => [c.name, c.type])]),
  );
}

/** The member's unexpired answer for the key, or undefined (inside the caller's `withTeam`). */
export async function readCached(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  key: string,
): Promise<ContextStarterChip[] | undefined> {
  const res = await tx.execute<{ chips: unknown }>(sql`
    SELECT chips FROM context_starter_cache
     WHERE team_id = ${teamId} AND user_id = ${userId} AND cache_key = ${key}
       AND expires_at > now()`);
  const raw = res.rows[0]?.chips;
  if (!Array.isArray(raw)) return undefined;
  const chips = raw.flatMap((c) => {
    const parsed = contextStarterChipSchema.safeParse(c);
    return parsed.success ? [parsed.data] : [];
  });
  return chips.length > 0 ? chips : undefined;
}

/** Stores (or replaces) the member's answer for 24 h. */
export async function writeCached(
  tx: KaijuTx,
  teamId: string,
  userId: string,
  key: string,
  chips: readonly ContextStarterChip[],
): Promise<void> {
  const expires = new Date(Date.now() + CONTEXT_STARTERS_CACHE_TTL_MS);
  await tx.execute(sql`
    INSERT INTO context_starter_cache (team_id, user_id, cache_key, chips, expires_at)
    VALUES (${teamId}, ${userId}, ${key}, ${JSON.stringify(chips)}::jsonb, ${expires.toISOString()}::timestamptz)
    ON CONFLICT (team_id, user_id, cache_key)
      DO UPDATE SET chips = EXCLUDED.chips, created_at = now(), expires_at = EXCLUDED.expires_at`);
}
