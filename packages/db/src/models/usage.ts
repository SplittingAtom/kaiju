import { sql } from "drizzle-orm";
import type { KaijuDb } from "../client.js";
import {
  USAGE_MODEL_MAX_CHARS,
  type UsageKind,
  type UsageRoute,
  type UsageSource,
} from "../schema/usage.js";
import { withTeam } from "../with-team.js";
import { GATEWAY_MODEL_SQL, currentModelSql } from "./gateway-names.js";

/**
 * One forwarded model call as the model-gateway shim measured it (KOBE-43). `runId` is the run the
 * shim attributed the call to (a sandbox call's verified run; a server call's triggering run,
 * KOBE-234); the thread and agent are looked up from it when the row is written.
 */
export interface ModelUsageRecord {
  /** Generated once when the call is recorded; a retried write of the same record is a no-op. */
  readonly id: string;
  readonly teamId: string;
  readonly userId: string;
  /** The calling sandbox; undefined for a server call (`kind` other than `run`). */
  readonly sandboxId: string | undefined;
  readonly runId: string | undefined;
  /** What made the call (KOBE-234); absent means `run`. */
  readonly kind?: UsageKind;
  readonly at: Date;
  readonly route: UsageRoute;
  readonly model: string;
  readonly status: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly usageSource: UsageSource;
  /**
   * Reasoning tokens within `outputTokens` (KOBE-557): reported, or estimated from the streamed
   * thinking text (`reasoningEstimated`); null or absent when unknown. Clamped to `outputTokens`.
   */
  readonly reasoningTokens?: number | null;
  readonly reasoningEstimated?: boolean;
  readonly durationMs: number;
  readonly ttfbMs: number | undefined;
  readonly aborted: boolean;
  /** Audio charged, in milliseconds (KOBE-1070 transcription calls only); absent otherwise. */
  readonly audioMs?: number;
}

const MAX_TOKENS = 2_000_000_000;
const tokens = (n: number) => Math.min(MAX_TOKENS, Math.max(0, Math.round(n)));
const millis = (n: number) => Math.min(MAX_TOKENS, Math.max(0, Math.round(n)));

/**
 * A long-prompt cache price left blank (KOBE-977 review): the normal cache price (itself
 * defaulting to the input price) scaled by long input / normal input, so a blank stays in the
 * provider's usual cache ratio instead of jumping to the long input price.
 */
const scaledCache = (column: string) =>
  sql.raw(
    `COALESCE(${column}, c.input_usd_per_mtok) * c.long_input_usd_per_mtok / NULLIF(c.input_usd_per_mtok, 0), c.long_input_usd_per_mtok`,
  );

/**
 * The price of call `v` (KOBE-977): for each catalog alias, its `model_prices` row in effect when
 * the call is recorded (the database's clock, `now()`: the caller's clock may differ, and a
 * price must never miss a call made just after it was saved); of those naming the call's model and priced, the one giving the
 * highest cost (several aliases may name one model: a budget never under-counts). A prompt (input
 * + cache read + cache write tokens) above the row's long-prompt threshold is charged at the
 * long-prompt prices. Blank cache prices default to the input price; in the tier, to the normal
 * cache price scaled like the input price. A transcription call's audio (KOBE-1070, `audio_ms`)
 * is charged at the row's per-minute price on top. Yields `id` and `cost` (dollars), no row when
 * the model has neither token nor audio prices.
 */
const PRICE_AT_CALL_SQL = sql`
            SELECT c.id,
                   COALESCE((CASE WHEN tier.long THEN
                      v.input_tokens * c.long_input_usd_per_mtok
                      + v.output_tokens * c.long_output_usd_per_mtok
                      + v.cache_read_tokens * COALESCE(c.long_cache_read_usd_per_mtok,
                          ${scaledCache("c.cache_read_usd_per_mtok")})
                      + v.cache_write_tokens * COALESCE(c.long_cache_write_usd_per_mtok,
                          ${scaledCache("c.cache_write_usd_per_mtok")})
                    ELSE
                      v.input_tokens * c.input_usd_per_mtok + v.output_tokens * c.output_usd_per_mtok
                      + v.cache_read_tokens * COALESCE(c.cache_read_usd_per_mtok, c.input_usd_per_mtok)
                      + v.cache_write_tokens * COALESCE(c.cache_write_usd_per_mtok, c.input_usd_per_mtok)
                    END) / 1000000, 0)
                   + COALESCE(v.audio_ms, 0)::numeric * COALESCE(c.usd_per_audio_minute, 0) / 60000
                     AS cost
              FROM (SELECT DISTINCT ON (m.alias) m.*
                      FROM model_prices m
                     WHERE m.effective_from <= now()
                     ORDER BY m.alias, m.effective_from DESC, m.id) c
              JOIN model_providers p ON p.id = c.provider_id
             CROSS JOIN LATERAL (
               SELECT c.long_prompt_tokens IS NOT NULL
                  AND v.input_tokens::bigint + v.cache_read_tokens + v.cache_write_tokens
                      > c.long_prompt_tokens AS long
             ) tier
             WHERE NOT c.retired
               AND (c.input_usd_per_mtok IS NOT NULL OR c.usd_per_audio_minute IS NOT NULL)
               AND ${GATEWAY_MODEL_SQL} = ${currentModelSql("v.model")}
             ORDER BY cost DESC, c.id
             LIMIT 1`;

/**
 * Writes usage rows (idempotent per record id), one transaction per team (RLS), with each call's
 * cost at the prices in effect when it was made, and the price row used ({@link PRICE_AT_CALL_SQL}).
 * A model without both an input and an output price has no cost.
 */
export async function recordModelUsage(
  db: KaijuDb,
  records: readonly ModelUsageRecord[],
): Promise<number> {
  const byTeam = new Map<string, ModelUsageRecord[]>();
  for (const r of records) byTeam.set(r.teamId, [...(byTeam.get(r.teamId) ?? []), r]);
  let written = 0;
  for (const [teamId, rows] of byTeam) {
    const payload = rows.map((r) => ({
      id: r.id,
      user_id: r.userId,
      sandbox_id: r.sandboxId ?? null,
      kind: r.kind ?? "run",
      run_id: r.runId ?? null,
      at: r.at.toISOString(),
      route: r.route,
      model: r.model.slice(0, USAGE_MODEL_MAX_CHARS),
      status: r.status,
      input_tokens: tokens(r.inputTokens),
      output_tokens: tokens(r.outputTokens),
      cache_read_tokens: tokens(r.cacheReadTokens),
      cache_write_tokens: tokens(r.cacheWriteTokens),
      usage_source: r.usageSource,
      reasoning_tokens:
        r.reasoningTokens == null
          ? null
          : Math.min(tokens(r.reasoningTokens), tokens(r.outputTokens)),
      reasoning_estimated: r.reasoningTokens != null && r.reasoningEstimated === true,
      duration_ms: millis(r.durationMs),
      ttfb_ms: r.ttfbMs === undefined ? null : millis(r.ttfbMs),
      aborted: r.aborted,
      audio_ms: r.audioMs === undefined ? null : millis(r.audioMs),
    }));
    written += await withTeam(db, teamId, async (tx) => {
      const res = await tx.execute(sql`
        INSERT INTO run_usage (team_id, id, at, user_id, sandbox_id, kind, run_id, thread_id, agent_id,
          route, model, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
          usage_source, reasoning_tokens, reasoning_estimated, cost_usd, price_id, duration_ms, ttfb_ms, aborted,
          audio_ms)
        SELECT ${teamId}::uuid, v.id, v.at, v.user_id, v.sandbox_id, v.kind, v.run_id, r.thread_id,
               t.agent_id,
               v.route, v.model, v.status, v.input_tokens, v.output_tokens, v.cache_read_tokens,
               v.cache_write_tokens, v.usage_source, v.reasoning_tokens, v.reasoning_estimated,
               price.cost, price.id,
               v.duration_ms, v.ttfb_ms, v.aborted, v.audio_ms
          FROM jsonb_to_recordset(${JSON.stringify(payload)}::jsonb) AS v(
                 id uuid, user_id uuid, sandbox_id uuid, kind text, run_id uuid, at timestamptz, route text,
                 model text, status smallint, input_tokens integer, output_tokens integer,
                 cache_read_tokens integer, cache_write_tokens integer, usage_source text,
                 reasoning_tokens integer, reasoning_estimated boolean, duration_ms integer, ttfb_ms integer, aborted boolean,
                 audio_ms integer)
          LEFT JOIN runs r ON r.team_id = ${teamId}::uuid AND r.id = v.run_id
          LEFT JOIN threads t ON t.team_id = ${teamId}::uuid AND t.id = r.thread_id
          LEFT JOIN LATERAL (${PRICE_AT_CALL_SQL}
          ) price ON true
        ON CONFLICT (team_id, id) DO NOTHING`);
      return res.rowCount ?? 0;
    });
  }
  return written;
}
