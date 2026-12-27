import {
  INPUT_MODALITIES,
  LONG_PROMPT_TOKENS_RANGE,
  MAX_USD_PER_AUDIO_MINUTE,
  MAX_USD_PER_MTOK,
  MODEL_ALIAS_PATTERN,
  MODEL_CAPABILITIES,
  MODEL_CONTEXT_WINDOW_RANGE,
  MODEL_OUTPUT_TOKENS_RANGE,
  MODEL_PROVIDER_KINDS,
  PROVIDER_ID_PATTERN,
  PROVIDER_MODEL_PATTERN,
} from "@kaiju/db";
import { z } from "zod";
import { LOCAL_EMBEDDING_PROVIDER_ID } from "./local-embedding.js";
import { teamThinkingMaxSchema, thinkingPolicySchema } from "./thinking.js";

/** Request bodies of the model admin API (KOBE-40). Errors never echo input (keys). */

export const providerIdSchema = z.string().max(32).regex(new RegExp(PROVIDER_ID_PATTERN));
export const aliasSchema = z.string().max(64).regex(new RegExp(MODEL_ALIAS_PATTERN));
const modelSchema = z
  .string()
  .max(200)
  .regex(new RegExp(PROVIDER_MODEL_PATTERN), "model must be the provider's model id");
const nameSchema = z
  .string()
  .trim()
  .min(1, "name is required")
  .max(100, "name is at most 100 characters")
  .regex(/^[^\p{Cc}]*$/u, "name must not contain control characters");
const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(200, "label is at most 200 characters")
  .regex(/^[^\p{Cc}]*$/u, "label must not contain control characters");

/** An API key: printable, no whitespace (pasted keys are trimmed). */
const apiKeySchema = z
  .string()
  .trim()
  .min(1, "api_key must not be empty")
  .max(4096, "api_key is too long")
  .regex(/^[\x21-\x7e]+$/, "api_key must be printable ASCII without spaces");

/** An http(s) endpoint without credentials, query or fragment. */
export const baseUrlSchema = z
  .string()
  .trim()
  .max(2048, "base_url is too long")
  .refine((v) => {
    if (!URL.canParse(v)) return false;
    const u = new URL(v);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      u.username === "" &&
      u.password === "" &&
      u.search === "" &&
      u.hash === ""
    );
  }, "base_url must be an http(s) URL without credentials, query or fragment")
  .transform((v) => v.replace(/\/+$/, ""));

export const PROMPT_CACHE_ANTHROPIC_ONLY =
  "prompt_cache_auto_inject is only for Anthropic providers";

export const addProviderSchema = z
  .strictObject({
    kind: z.enum(MODEL_PROVIDER_KINDS, { error: "kind is not a supported provider kind" }),
    /** Vendor kinds are their own id; OpenAI-compatible endpoints need one. */
    id: providerIdSchema.optional(),
    name: nameSchema,
    base_url: baseUrlSchema.optional(),
    api_key: apiKeySchema.optional(),
    allow_private_network: z.boolean().default(false),
    /** KOBE-1068: the gateway's automatic prompt caching (Anthropic providers only). */
    prompt_cache_auto_inject: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    if (v.prompt_cache_auto_inject && v.kind !== "anthropic") {
      ctx.addIssue({ code: "custom", message: PROMPT_CACHE_ANTHROPIC_ONLY });
    }
    if (v.kind === "openai_compatible") {
      if (!v.id) ctx.addIssue({ code: "custom", message: "id is required for this kind" });
      // KOBE-659: the chart's in-cluster embedding service is the gateway provider `kaiju-local`.
      if (v.id === LOCAL_EMBEDDING_PROVIDER_ID) {
        ctx.addIssue({
          code: "custom",
          message: "id local is reserved for the in-cluster embedding service",
        });
      }
    } else if (v.id !== undefined && v.id !== v.kind) {
      ctx.addIssue({ code: "custom", message: "id must equal kind for this provider" });
    }
    if ((v.kind === "ollama" || v.kind === "openai_compatible") && !v.base_url) {
      ctx.addIssue({ code: "custom", message: "base_url is required for this kind" });
    }
    if ((v.kind === "openai" || v.kind === "anthropic" || v.kind === "gemini") && !v.api_key) {
      ctx.addIssue({ code: "custom", message: "api_key is required for this kind" });
    }
  });
export type AddProviderInput = z.infer<typeof addProviderSchema>;

export const updateProviderSchema = z
  .strictObject({
    name: nameSchema.optional(),
    base_url: baseUrlSchema.nullable().optional(),
    /** A new key; null removes it (only for kinds that work without one). */
    api_key: apiKeySchema.nullable().optional(),
    allow_private_network: z.boolean().optional(),
    prompt_cache_auto_inject: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "nothing to change");
export type UpdateProviderInput = z.infer<typeof updateProviderSchema>;

/** Dollars per million tokens (KOBE-43); null clears it. Stored to six decimals. */
const priceSchema = z
  .number({ error: "prices are numbers (dollars per million tokens)" })
  .min(0, "prices cannot be negative")
  .max(MAX_USD_PER_MTOK, `prices are at most ${MAX_USD_PER_MTOK} dollars per million tokens`)
  .nullable();

/**
 * One optional long-prompt tier (KOBE-977, MP-6): a call whose prompt (input + cache tokens) is
 * above `threshold_tokens` is charged at these prices; blank cache prices default to the normal cache price scaled by long input / input.
 * Null removes it. Needs the base input and output prices.
 */
const longPromptSchema = z
  .strictObject({
    threshold_tokens: z
      .number({ error: "the long-prompt threshold is a number of tokens" })
      .int("the long-prompt threshold is a whole number of tokens")
      .min(
        LONG_PROMPT_TOKENS_RANGE[0],
        `the long-prompt threshold is between ${LONG_PROMPT_TOKENS_RANGE[0]} and ${LONG_PROMPT_TOKENS_RANGE[1]} tokens`,
      )
      .max(
        LONG_PROMPT_TOKENS_RANGE[1],
        `the long-prompt threshold is between ${LONG_PROMPT_TOKENS_RANGE[0]} and ${LONG_PROMPT_TOKENS_RANGE[1]} tokens`,
      ),
    input_usd_per_mtok: priceSchema.unwrap(),
    output_usd_per_mtok: priceSchema.unwrap(),
    cache_read_usd_per_mtok: priceSchema.optional(),
    cache_write_usd_per_mtok: priceSchema.optional(),
  })
  .nullable();
export type LongPromptInput = z.infer<typeof longPromptSchema>;

/** Optional catalog prices; without input and output prices calls have no cost (D30 budgets). */
const priceFields = {
  input_usd_per_mtok: priceSchema.optional(),
  output_usd_per_mtok: priceSchema.optional(),
  cache_read_usd_per_mtok: priceSchema.optional(),
  cache_write_usd_per_mtok: priceSchema.optional(),
  long_prompt: longPromptSchema.optional(),
  /** KOBE-1070: a transcription model's price in dollars per minute of audio; null clears it. */
  usd_per_audio_minute: z
    .number({ error: "the audio price is a number (dollars per minute)" })
    .min(0, "prices cannot be negative")
    .max(
      MAX_USD_PER_AUDIO_MINUTE,
      `the audio price is at most ${MAX_USD_PER_AUDIO_MINUTE} dollars per minute`,
    )
    .nullable()
    .optional(),
};

/**
 * What a model accepts as input (KOBE-191). `text` is implied: the stored list always starts with
 * it, so a client may send just `["image"]`.
 */
const inputModalitiesSchema = z
  .array(z.enum(INPUT_MODALITIES, { error: "input modalities are text and image" }))
  .max(INPUT_MODALITIES.length)
  .transform((v) => INPUT_MODALITIES.filter((m) => m === "text" || v.includes(m)));

const tokenCount = (what: string, [min, max]: readonly [number, number]) =>
  z
    .number({ error: `${what} is a number of tokens` })
    .int(`${what} is a whole number of tokens`)
    .min(min, `${what} is between ${min} and ${max} tokens`)
    .max(max, `${what} is between ${min} and ${max} tokens`)
    .nullable();

/**
 * A model's output limit and context window (KOBE-259; null: the site default) and whether it
 * reasons (it then gets the higher output default).
 */
const tokenLimitFields = {
  max_output_tokens: tokenCount("the output limit", MODEL_OUTPUT_TOKENS_RANGE).optional(),
  context_window: tokenCount("the context window", MODEL_CONTEXT_WINDOW_RANGE).optional(),
  reasoning: z.boolean({ error: "reasoning is true or false" }).optional(),
  /** KOBE-260: how the model's thinking is controlled, allowed and bounded (the whole policy). */
  thinking: thinkingPolicySchema.optional(),
};

export const addCatalogSchema = z.strictObject({
  alias: aliasSchema,
  provider_id: providerIdSchema,
  model: modelSchema,
  label: labelSchema.optional(),
  input_modalities: inputModalitiesSchema.optional(),
  /**
   * KOBE-1070: `chat` (default) or `transcription` (composer dictation's model, chosen in the
   * Site settings; never in a picker or a Workspace). Fixed once added.
   */
  capability: z
    .enum(MODEL_CAPABILITIES, { error: "capability is chat or transcription" })
    .optional(),
  ...priceFields,
  ...tokenLimitFields,
});
export type AddCatalogInput = z.infer<typeof addCatalogSchema>;

/**
 * The values the caller saw (KOBE-622): the update is refused `changed_since_approval` under the
 * row lock when any named one differs now (the Kaiju MCP tool sends the approved before-state).
 */
export const catalogExpectedSchema = z
  .strictObject({
    label: z.string().max(200).nullable(),
    input_usd_per_mtok: z.number().nullable(),
    output_usd_per_mtok: z.number().nullable(),
    max_output_tokens: z.number().int().nullable(),
    context_window: z.number().int().nullable(),
  })
  .partial();
export type CatalogExpected = z.infer<typeof catalogExpectedSchema>;

export const updateCatalogSchema = z
  .strictObject({
    provider_id: providerIdSchema.optional(),
    model: modelSchema.optional(),
    label: labelSchema.nullable().optional(),
    input_modalities: inputModalitiesSchema.optional(),
    ...priceFields,
    ...tokenLimitFields,
    expected: catalogExpectedSchema.optional(),
  })
  .refine((v) => Object.keys(v).filter((k) => k !== "expected").length > 0, "nothing to change");
export type UpdateCatalogInput = z.infer<typeof updateCatalogSchema>;

export const teamModelSchema = z.strictObject({
  enabled: z.boolean(),
  /** Make this the team's default (requires enabled). */
  is_default: z.boolean().optional(),
  /**
   * The team's highest thinking level for this model (KOBE-260; requires enabled): it can only
   * narrow the site's; null goes back to the site's.
   */
  thinking_max: teamThinkingMaxSchema.optional(),
  /**
   * KOBE-621: the team's setting as the caller saw it; another one is a 409
   * `changed_since_approval` (a Kaiju MCP write's approved before-state).
   */
  expected: z
    .strictObject({
      enabled: z.boolean(),
      is_default: z.boolean(),
      thinking_max: teamThinkingMaxSchema,
    })
    .optional(),
});
export type TeamModelInput = z.infer<typeof teamModelSchema>;

/** The price suggestion's query (KOBE-977): a configured provider and its model id. */
export const priceSuggestionQuerySchema = z.strictObject({
  provider_id: providerIdSchema,
  model: modelSchema,
});

/** Catalog size bound (site-wide table; keeps the gateway sync and team pages small). */
export const MAX_CATALOG_ENTRIES = 200;
export const MAX_PROVIDERS = 50;
