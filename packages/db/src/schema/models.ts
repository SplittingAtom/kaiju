import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./auth.js";
import { teams } from "./teams.js";

// Models and the model gateway (KOBE-40, spec D6, D30). Site admins own the **providers** (with
// their API keys) and the **model catalog** (aliases such as `fast`, `smart`, `local` mapped to a
// provider's model); team admins enable a subset of the catalog with one default (`team_models`).
// Kaiju is the source of truth: the server reconciles Bifrost (the gateway) from these rows, and
// sandboxes reach Bifrost only through Kaiju's model-gateway shim with their session token, which
// the shim swaps for the (team, user) Bifrost virtual key in `model_gateway_keys`.

/** Provider kinds (D30): any OpenAI-compatible endpoint, Anthropic native, Gemini, local Ollama. */
export const MODEL_PROVIDER_KINDS = [
  "openai",
  "anthropic",
  "gemini",
  "ollama",
  "openai_compatible",
] as const;
export const modelProviderKind = pgEnum("model_provider_kind", MODEL_PROVIDER_KINDS);
export type ModelProviderKind = (typeof MODEL_PROVIDER_KINDS)[number];

/** Kinds whose endpoint must be given (no public default); the others default to the vendor's. */
export const PROVIDER_KINDS_NEEDING_BASE_URL: readonly ModelProviderKind[] = [
  "ollama",
  "openai_compatible",
];
/** Kinds that need an API key (Ollama and many self-hosted OpenAI-compatible servers do not). */
export const PROVIDER_KINDS_NEEDING_KEY: readonly ModelProviderKind[] = [
  "openai",
  "anthropic",
  "gemini",
];

/** Provider id: a short slug. Vendor kinds use the kind itself (one provider per vendor). */
export const PROVIDER_ID_PATTERN = "^[a-z][a-z0-9-]{0,30}[a-z0-9]$";
/** Catalog alias (`fast`, `smart`, `local`, `claude-sonnet-4.5`): what agents name in `model:`. */
export const MODEL_ALIAS_PATTERN = "^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$";
/** A provider's model id as the provider spells it (no whitespace, no control characters). */
export const PROVIDER_MODEL_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$";

/** Input modalities a catalog model may declare (KOBE-191). Text is always present. */
export const INPUT_MODALITIES = ["text", "image"] as const;
export type InputModality = (typeof INPUT_MODALITIES)[number];

/**
 * Bounds of a catalog model's output limit and context window in tokens (KOBE-259). The output
 * ceiling matches the model gateway's per-call charge ceiling (`usage/charge.ts`), so a call's
 * budget reservation is never less than the output it may produce; the window's ceiling is above
 * any model offered today. Null means the site-wide default (server config, chart value).
 */
export const MODEL_OUTPUT_TOKENS_RANGE = [256, 131_072] as const;
export const MODEL_CONTEXT_WINDOW_RANGE = [1_024, 10_000_000] as const;

/**
 * Thinking levels and controls (KOBE-260; the same lists as `@kaiju/protocol` thinking.ts, which
 * holds the rules: a server test checks they agree). Levels are ordered.
 */
export const THINKING_LEVELS = ["off", "low", "medium", "high"] as const;
export type ThinkingLevelValue = (typeof THINKING_LEVELS)[number];
export const THINKING_CONTROLS = [
  "none",
  "reasoning_effort",
  "anthropic_adaptive",
  "anthropic_effort",
  "anthropic_budget",
  "gemini_budget",
] as const;
export type ThinkingControlValue = (typeof THINKING_CONTROLS)[number];
/** Controls that cannot turn thinking off (their lowest level is `low`). */
export const THINKING_CONTROLS_WITHOUT_OFF = ["anthropic_effort"] as const;
/** A model's lowest level: `off`, or `low` for a model that cannot turn thinking off. */
export const THINKING_LOWEST = ["off", "low"] as const;
export type ThinkingLowestValue = (typeof THINKING_LOWEST)[number];

const sqlList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
/** `column IS NULL OR column IN (levels)`, for the level columns of several tables. */
export const thinkingLevelCheck = (column: unknown) =>
  sql`${column} IS NULL OR ${column} IN (${sqlList(THINKING_LEVELS)})`;
const levelRank = (column: unknown) =>
  sql`array_position(ARRAY[${sqlList(THINKING_LEVELS)}]::text[], ${column})`;

const ts = () => timestamp({ withTimezone: true }).notNull().defaultNow();

/**
 * Highest price per million tokens an admin may set (KOBE-43): far above any real model, low
 * enough that a slip of the keyboard cannot overflow the ledger's cost column.
 */
export const MAX_USD_PER_MTOK = 10_000;
/**
 * Highest price per minute of audio an admin may set (KOBE-1070): far above any real
 * transcription model (cents a minute), low enough that a slip cannot overflow the ledger.
 */
export const MAX_USD_PER_AUDIO_MINUTE = 100;

/**
 * What a catalog model is for (KOBE-1070): `chat` (every model before it: pickers, team
 * enablement, runs) or `transcription` (composer dictation through the Site's model, chosen in
 * the Site setting Dictation; never in a picker, never enabled by a Workspace). Set when the
 * entry is added and never changed (migration trigger).
 */
export const MODEL_CAPABILITIES = ["chat", "transcription"] as const;
export type ModelCapability = (typeof MODEL_CAPABILITIES)[number];

/** A catalog price: dollars per million tokens, up to six decimals. */
const price = () => numeric({ precision: 14, scale: 6, mode: "number" });

/**
 * Bounds of a model's long-prompt threshold in prompt tokens (KOBE-977, MP-6): a prompt larger
 * than it is charged at the long-prompt prices. The same range as a context window.
 */
export const LONG_PROMPT_TOKENS_RANGE = MODEL_CONTEXT_WINDOW_RANGE;

/** The price columns a catalog entry and a price-history row share (KOBE-43, KOBE-977). */
const priceColumns = () => ({
  inputUsdPerMtok: price(),
  outputUsdPerMtok: price(),
  cacheReadUsdPerMtok: price(),
  cacheWriteUsdPerMtok: price(),
  /**
   * One optional long-prompt tier (KOBE-977, MP-6): a call whose prompt (input + cache read +
   * cache write tokens) is above `longPromptTokens` is charged at these prices instead; cache
   * prices default to the normal cache price scaled by long input / input. Set only on top of the base prices.
   */
  longPromptTokens: integer(),
  longInputUsdPerMtok: price(),
  longOutputUsdPerMtok: price(),
  longCacheReadUsdPerMtok: price(),
  longCacheWriteUsdPerMtok: price(),
  /**
   * Dollars per minute of audio (KOBE-1070): a transcription model's price, charged on the
   * usage row's `audio_ms`; on top of any token prices the model also has. Null: none.
   */
  usdPerAudioMinute: price(),
});

type PriceTable = {
  [K in keyof ReturnType<typeof priceColumns>]: unknown;
};

/** The price CHECKs of both tables: bounds, and prices that come as sets. */
const priceChecks = (name: string, t: PriceTable) => [
  check(
    `${name}_prices`,
    sql`${sql.join(
      [
        t.inputUsdPerMtok,
        t.outputUsdPerMtok,
        t.cacheReadUsdPerMtok,
        t.cacheWriteUsdPerMtok,
        t.longInputUsdPerMtok,
        t.longOutputUsdPerMtok,
        t.longCacheReadUsdPerMtok,
        t.longCacheWriteUsdPerMtok,
      ].map((c) => sql`(${c} IS NULL OR ${c} BETWEEN 0 AND ${sql.raw(String(MAX_USD_PER_MTOK))})`),
      sql` AND `,
    )}`,
  ),
  check(
    `${name}_audio_price`,
    sql`${t.usdPerAudioMinute} IS NULL OR ${t.usdPerAudioMinute} BETWEEN 0 AND ${sql.raw(String(MAX_USD_PER_AUDIO_MINUTE))}`,
  ),
  // KOBE-43 review: prices come as a set (input and output together; cache only with them).
  check(
    `${name}_price_set`,
    sql`(${t.inputUsdPerMtok} IS NULL) = (${t.outputUsdPerMtok} IS NULL)
        AND (${t.inputUsdPerMtok} IS NOT NULL OR (${t.cacheReadUsdPerMtok} IS NULL AND ${t.cacheWriteUsdPerMtok} IS NULL))`,
  ),
  // KOBE-977: the long-prompt tier is a threshold with input and output prices, only on top of
  // the base prices; its cache prices only with it.
  check(
    `${name}_long_prompt`,
    sql`(${t.longPromptTokens} IS NULL) = (${t.longInputUsdPerMtok} IS NULL)
        AND (${t.longPromptTokens} IS NULL) = (${t.longOutputUsdPerMtok} IS NULL)
        AND (${t.longPromptTokens} IS NULL OR (${t.inputUsdPerMtok} IS NOT NULL
          AND ${t.longPromptTokens} BETWEEN ${sql.raw(String(LONG_PROMPT_TOKENS_RANGE[0]))} AND ${sql.raw(String(LONG_PROMPT_TOKENS_RANGE[1]))}))
        AND (${t.longPromptTokens} IS NOT NULL OR (${t.longCacheReadUsdPerMtok} IS NULL AND ${t.longCacheWriteUsdPerMtok} IS NULL))`,
  ),
];

/**
 * Site-wide (†): model providers and their API keys. The key is sealed with the server's
 * provider-key secret (`secret-box.ts`, AAD bound to the provider id) and never returned by any
 * API; `key_revision` counts key changes (the gateway's copy carries it, so a change is pushed).
 */
export const modelProviders = pgTable(
  "model_providers",
  {
    id: text().primaryKey(),
    kind: modelProviderKind().notNull(),
    /** Display name for the admin console. */
    name: text().notNull(),
    /** Endpoint override (required for Ollama and OpenAI-compatible servers). */
    baseUrl: text(),
    /** Let the gateway reach private addresses (RFC 1918) for this provider: local models. */
    allowPrivateNetwork: boolean().notNull().default(false),
    /**
     * KOBE-1068: the gateway's automatic prompt caching (Bifrost `prompt_cache.auto_inject`): one
     * cache marker on calls that carry none. Anthropic providers only; off by default.
     */
    promptCacheAutoInject: boolean().notNull().default(false),
    apiKeyEnc: text(),
    keyRevision: integer().notNull().default(0),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: ts(),
    updatedAt: ts(),
  },
  (t) => [
    check("model_providers_id", sql`${t.id} ~ ${sql.raw(`'${PROVIDER_ID_PATTERN}'`)}`),
    // A vendor kind is configured once, under its own name.
    check(
      "model_providers_vendor_id",
      sql`${t.kind} = 'openai_compatible' OR ${t.id} = ${t.kind}::text`,
    ),
    check(
      "model_providers_base_url",
      sql`CASE WHEN ${t.baseUrl} IS NULL THEN ${t.kind} NOT IN ('ollama', 'openai_compatible')
        ELSE ${t.baseUrl} ~ '^https?://' AND char_length(${t.baseUrl}) <= 2048 END`,
    ),
    check(
      "model_providers_key",
      sql`${t.kind} IN ('ollama', 'openai_compatible') OR ${t.apiKeyEnc} IS NOT NULL`,
    ),
    check("model_providers_name", sql`char_length(${t.name}) BETWEEN 1 AND 100`),
    check("model_providers_key_revision", sql`${t.keyRevision} >= 0`),
    check(
      "model_providers_prompt_cache",
      sql`NOT ${t.promptCacheAutoInject} OR ${t.kind} = 'anthropic'`,
    ),
  ],
);

/**
 * Site-wide (†): the model catalog (the ceiling teams choose from). Deleting an alias removes
 * every team's enablement of it (cascade into `team_models`, audited); a provider with catalog
 * entries cannot be deleted.
 */
export const modelCatalog = pgTable(
  "model_catalog",
  {
    alias: text().primaryKey(),
    providerId: text()
      .notNull()
      .references(() => modelProviders.id, { onDelete: "restrict" }),
    model: text().notNull(),
    label: text(),
    /**
     * Optional prices in dollars per million tokens (KOBE-43; D30 dollar budgets). Providers such
     * as Ollama publish none, so an admin sets them; without input and output prices a call has
     * no cost (tokens are still counted). Cache reads and writes default to the input price.
     */
    ...priceColumns(),
    /**
     * What the model accepts as input (KOBE-191): `text` always, `image` when it can see images.
     * The server sends an image attachment inline only when `image` is listed. Default text-only.
     */
    inputModalities: text()
      .array()
      .notNull()
      .default(sql`'{text}'::text[]`),
    /**
     * The most output tokens one call may ask for (KOBE-259; Pi's `maxTokens`, sent as the
     * request's `max_tokens`). Reasoning tokens count against it. Null: the site default
     * for the model's kind (see {@link reasoning}).
     */
    maxOutputTokens: integer(),
    /** The model's context window in tokens (KOBE-259, absorbs KOBE-210). Null: the default. */
    contextWindow: integer(),
    /**
     * The model reasons (thinks) before it answers, set by an admin (KOBE-259): such a model gets
     * the higher default output limit, as its hidden reasoning spends the same allowance.
     */
    reasoning: boolean().notNull().default(false),
    /** What the model is for (KOBE-1070, {@link MODEL_CAPABILITIES}): `chat` unless set. */
    capability: text().$type<ModelCapability>().notNull().default("chat"),
    /**
     * How the gateway sets this model's thinking (KOBE-260; `THINKING_CONTROLS`), chosen by an
     * admin for the provider, never guessed from the model name. `none`: Kaiju sends nothing.
     */
    thinkingControl: text().$type<ThinkingControlValue>().notNull().default("none"),
    /** Thinking may be on (false: every run thinks `off`; needs a control that can turn it off). */
    thinkingAllowed: boolean().notNull().default(false),
    /** The level runs use when the conversation chose none (set only when thinking is allowed). */
    thinkingDefault: text().$type<ThinkingLevelValue>(),
    /** The highest level members may pick (set only when thinking is allowed; above `off`). */
    thinkingMax: text().$type<ThinkingLevelValue>(),
    /**
     * The lowest level the model accepts (KOBE-260 review S2): `low` for a model whose provider
     * cannot turn thinking off (o3, Gemini 2.5 Pro, Claude Sonnet 5.5, …), so "off" means low.
     */
    thinkingLowest: text().$type<ThinkingLowestValue>().notNull().default("off"),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: ts(),
    updatedAt: ts(),
  },
  (t) => [
    ...priceChecks("model_catalog", t),
    check("model_catalog_capability", sql`${t.capability} IN (${sqlList(MODEL_CAPABILITIES)})`),
    check(
      "model_catalog_input_modalities",
      sql`${t.inputModalities} <@ ${sql.raw(`ARRAY[${INPUT_MODALITIES.map((m) => `'${m}'`).join(",")}]::text[]`)}
        AND ${t.inputModalities} @> ARRAY['text']::text[]`,
    ),
    check(
      "model_catalog_max_output_tokens",
      sql`${t.maxOutputTokens} IS NULL OR ${t.maxOutputTokens} BETWEEN ${sql.raw(String(MODEL_OUTPUT_TOKENS_RANGE[0]))} AND ${sql.raw(String(MODEL_OUTPUT_TOKENS_RANGE[1]))}`,
    ),
    check(
      "model_catalog_context_window",
      sql`${t.contextWindow} IS NULL OR ${t.contextWindow} BETWEEN ${sql.raw(String(MODEL_CONTEXT_WINDOW_RANGE[0]))} AND ${sql.raw(String(MODEL_CONTEXT_WINDOW_RANGE[1]))}`,
    ),
    // The output limit leaves room for input in the window.
    check(
      "model_catalog_output_within_context",
      sql`${t.maxOutputTokens} IS NULL OR ${t.contextWindow} IS NULL OR ${t.maxOutputTokens} < ${t.contextWindow}`,
    ),
    check(
      "model_catalog_thinking_values",
      sql`${t.thinkingControl} IN (${sqlList(THINKING_CONTROLS)})
        AND (${thinkingLevelCheck(t.thinkingDefault)}) AND (${thinkingLevelCheck(t.thinkingMax)})
        AND ${t.thinkingLowest} IN (${sqlList(THINKING_LOWEST)})`,
    ),
    // KOBE-260: no control, no levels; a control only on a reasoning model; levels exactly when
    // thinking is allowed, default <= max, max above off; a control that can't turn thinking off
    // is always allowed and never defaults to off.
    check(
      "model_catalog_thinking_shape",
      sql`CASE WHEN ${t.thinkingControl} = 'none'
          THEN NOT ${t.thinkingAllowed} AND ${t.thinkingDefault} IS NULL AND ${t.thinkingMax} IS NULL
            AND ${t.thinkingLowest} = 'off'
        WHEN NOT ${t.reasoning} THEN false
        WHEN ${t.thinkingControl} IN (${sqlList(THINKING_CONTROLS_WITHOUT_OFF)})
          AND ${t.thinkingLowest} <> 'low' THEN false
        WHEN NOT ${t.thinkingAllowed}
          THEN ${t.thinkingLowest} = 'off'
            AND ${t.thinkingDefault} IS NULL AND ${t.thinkingMax} IS NULL
        ELSE ${t.thinkingDefault} IS NOT NULL AND ${t.thinkingMax} IS NOT NULL
          AND ${t.thinkingMax} <> 'off'
          AND ${levelRank(t.thinkingDefault)} <= ${levelRank(t.thinkingMax)}
          AND ${levelRank(t.thinkingLowest)} <= ${levelRank(t.thinkingDefault)}
        END`,
    ),
    check("model_catalog_alias", sql`${t.alias} ~ ${sql.raw(`'${MODEL_ALIAS_PATTERN}'`)}`),
    check("model_catalog_model", sql`${t.model} ~ ${sql.raw(`'${PROVIDER_MODEL_PATTERN}'`)}`),
    check(
      "model_catalog_label",
      sql`${t.label} IS NULL OR char_length(${t.label}) BETWEEN 1 AND 200`,
    ),
  ],
);

/**
 * Site-wide (KOBE-977): the price history of every catalog alias, effective-dated, so a price
 * change never rewrites past spend and a call's cost can be explained. Append-only: a trigger on
 * `model_catalog` adds a row whenever an alias is added, its prices or the model it names change,
 * or it is removed (`retired`, no prices); the app role may only read and insert. A call is
 * charged at each matching alias's row in effect at the call's time (`run_usage.price_id`). No FK
 * to the catalog: the history outlives the alias.
 */
export const modelPrices = pgTable(
  "model_prices",
  {
    id: uuid().primaryKey().defaultRandom(),
    alias: text().notNull(),
    providerId: text().notNull(),
    model: text().notNull(),
    /** From when these prices apply (until the alias's next row). */
    effectiveFrom: timestamp({ withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    ...priceColumns(),
    /** The alias left the catalog: from then on its calls have no price from it. */
    retired: boolean().notNull().default(false),
  },
  (t) => [
    index("model_prices_alias_idx").on(t.alias, t.effectiveFrom),
    ...priceChecks("model_prices", t),
    check(
      "model_prices_retired",
      sql`NOT ${t.retired} OR (${t.inputUsdPerMtok} IS NULL AND ${t.longPromptTokens} IS NULL AND ${t.usdPerAudioMinute} IS NULL)`,
    ),
  ],
);

/**
 * Site-wide (KOBE-977, MP-3): the price list a Site admin refreshed from models.dev through the
 * egress proxy, replacing the bundled snapshot for suggestions. One row at most (`id` = 1); the
 * list is reduced to prices and limits before it is stored.
 */
export const modelPriceList = pgTable(
  "model_price_list",
  {
    id: smallint().primaryKey().default(1),
    /** `{ "<models.dev provider>": { "<model id>": { cost, limit } } }` (`price-list.ts`). */
    data: jsonb().notNull(),
    fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    fetchedBy: uuid()
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    check("model_price_list_one", sql`${t.id} = 1`),
    check("model_price_list_size", sql`octet_length(${t.data}::text) <= 8388608`),
  ],
);

/** Team table: the catalog aliases a team enabled, at most one of them its default. */
export const teamModels = pgTable(
  "team_models",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    alias: text()
      .notNull()
      .references(() => modelCatalog.alias, { onDelete: "cascade" }),
    isDefault: boolean().notNull().default(false),
    /**
     * The team's highest thinking level for this model (KOBE-260): it can only narrow the site's
     * (`off` turns thinking off for the team). Null: the site's settings.
     */
    thinkingMax: text().$type<ThinkingLevelValue>(),
    enabledBy: uuid()
      .notNull()
      .references(() => users.id),
    enabledAt: ts(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.alias] }),
    uniqueIndex("team_models_default_idx")
      .on(t.teamId)
      .where(sql`${t.isDefault}`),
    check("team_models_thinking_max", thinkingLevelCheck(t.thinkingMax)),
  ],
);

/**
 * Team table: the Bifrost virtual key of each (team, member), written by the server's gateway
 * sync and read by the model-gateway shim. The value is sealed with the virtual-key secret (shared
 * by the server and the shim only; AAD bound to team and user).
 */
export const modelGatewayKeys = pgTable(
  "model_gateway_keys",
  {
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Bifrost's id of the virtual key. */
    vkId: text().notNull(),
    vkValueEnc: text().notNull(),
    updatedAt: ts(),
  },
  (t) => [
    primaryKey({ columns: [t.teamId, t.userId] }),
    check("model_gateway_keys_vk_id", sql`char_length(${t.vkId}) BETWEEN 1 AND 128`),
  ],
);

/**
 * Site-wide (†), one row: gateway sync progress. Every committed admin change bumps
 * `desired_version`; the sync records the version a successful pass applied, so "Bifrost reflects
 * every change" is `synced_version >= desired_version` (admin status, e2e).
 */
export const modelGatewayState = pgTable(
  "model_gateway_state",
  {
    id: smallint().primaryKey().default(1),
    desiredVersion: bigint({ mode: "number" }).notNull().default(1),
    syncedVersion: bigint({ mode: "number" }).notNull().default(0),
    lastAttemptAt: timestamp({ withTimezone: true }),
    lastSyncedAt: timestamp({ withTimezone: true }),
    /** Machine-readable failure of the last pass (null after a success); never a message. */
    lastError: text(),
  },
  (t) => [
    check("model_gateway_state_singleton", sql`${t.id} = 1`),
    check(
      "model_gateway_state_error",
      sql`${t.lastError} IS NULL OR ${t.lastError} ~ '^[a-z0-9_]{1,64}$'`,
    ),
  ],
);
