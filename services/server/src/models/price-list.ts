import {
  LONG_PROMPT_TOKENS_RANGE,
  MAX_USD_PER_MTOK,
  MODEL_CONTEXT_WINDOW_RANGE,
  MODEL_OUTPUT_TOKENS_RANGE,
  normalizeHost,
  type ModelProviderKind,
} from "@kaiju/db";

/**
 * Suggested model prices from models.dev (KOBE-977, MP-1..MP-3): a public, MIT-licensed list of
 * model prices and limits. Kaiju bundles a snapshot (`services/server/model-prices/`, refreshed
 * each release by `scripts/update-model-prices.mjs`); a Site admin may refresh it through the
 * egress proxy. Suggestions only prefill the catalog editor: nothing changes until the admin
 * saves (MP-2). The list is untrusted input: {@link reducePriceList} keeps only well-formed,
 * bounded prices and limits.
 */
export const MODELS_DEV_URL = "https://models.dev/api.json";
export const MODELS_DEV_HOST = "models.dev";

export interface PriceTier {
  /** The prompt size (tokens) above which the tier applies. */
  readonly size: number;
  readonly input: number;
  readonly output: number;
  readonly cache_read?: number;
  readonly cache_write?: number;
}
export interface PriceListModel {
  readonly cost?: {
    readonly input: number;
    readonly output: number;
    readonly cache_read?: number;
    readonly cache_write?: number;
    readonly tier?: PriceTier;
  };
  readonly limit?: { readonly context?: number; readonly output?: number };
}
export interface PriceListProvider {
  /** The provider's OpenAI-compatible endpoint, when models.dev names one. */
  readonly api?: string;
  readonly models: Readonly<Record<string, PriceListModel>>;
}
export type PriceList = Readonly<Record<string, PriceListProvider>>;

/** The stored and bundled form: the list and when it was fetched. */
export interface PriceListDocument {
  readonly source: string;
  readonly fetched_at: string;
  readonly providers: PriceList;
}

/** What the catalog editor prefills (the API's field names). */
export interface PriceSuggestion {
  /** The models.dev provider and model the prices are for. */
  readonly provider: string;
  readonly model: string;
  readonly input_usd_per_mtok: number | null;
  readonly output_usd_per_mtok: number | null;
  readonly cache_read_usd_per_mtok: number | null;
  readonly cache_write_usd_per_mtok: number | null;
  readonly long_prompt: {
    readonly threshold_tokens: number;
    readonly input_usd_per_mtok: number;
    readonly output_usd_per_mtok: number;
    readonly cache_read_usd_per_mtok: number | null;
    readonly cache_write_usd_per_mtok: number | null;
  } | null;
  readonly context_window: number | null;
  readonly max_output_tokens: number | null;
}

/**
 * Providers in the bundled snapshot: the vendors Kaiju speaks natively and the common
 * OpenAI-compatible hosts. A refreshed list keeps every provider.
 */
export const BUNDLED_PROVIDERS = [
  "anthropic",
  "openai",
  "google",
  "ollama-cloud",
  "deepseek",
  "mistral",
  "xai",
  "groq",
  "openrouter",
  "togetherai",
  "fireworks-ai",
  "cerebras",
  "moonshotai",
  "alibaba",
  "zai",
  "perplexity",
  "cohere",
  "deepinfra",
  "amazon-bedrock",
  "azure",
  "google-vertex",
  "nvidia",
  "huggingface",
  "minimax",
] as const;

/** The models.dev provider of a vendor kind (OpenAI-compatible and Ollama go by id or endpoint). */
const KIND_PROVIDER: Partial<Record<ModelProviderKind, string>> = {
  openai: "openai",
  anthropic: "anthropic",
  gemini: "google",
};

const MAX_PROVIDERS = 1_000;
const MAX_MODELS_PER_PROVIDER = 2_000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);
const price = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_USD_PER_MTOK
    ? Math.round(v * 1e6) / 1e6
    : undefined;
const tokens = (v: unknown, [min, max]: readonly [number, number]): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined;
/** `T` with its possibly-undefined properties optional instead (exact optional properties). */
type Defined<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};
/** Drops undefined values. */
const defined = <T extends object>(o: T): Defined<T> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Defined<T>;

function reduceTier(cost: Raw): PriceTier | undefined {
  const tiers = Array.isArray(cost.tiers) ? cost.tiers : [];
  // One tier per model (MP-6): the first context tier.
  const first = tiers.find(
    (t): t is Raw => isObject(t) && isObject(t.tier) && t.tier.type === "context",
  );
  if (!first || !isObject(first.tier)) return undefined;
  const size = tokens(first.tier.size, LONG_PROMPT_TOKENS_RANGE);
  const input = price(first.input);
  const output = price(first.output);
  if (size === undefined || input === undefined || output === undefined) return undefined;
  return defined({
    size,
    input,
    output,
    cache_read: price(first.cache_read),
    cache_write: price(first.cache_write),
  });
}

function reduceModel(raw: unknown): PriceListModel | undefined {
  if (!isObject(raw)) return undefined;
  let cost: PriceListModel["cost"];
  if (isObject(raw.cost)) {
    const input = price(raw.cost.input);
    const output = price(raw.cost.output);
    if (input !== undefined && output !== undefined) {
      cost = defined({
        input,
        output,
        cache_read: price(raw.cost.cache_read),
        cache_write: price(raw.cost.cache_write),
        tier: reduceTier(raw.cost),
      });
    }
  }
  let limit: PriceListModel["limit"];
  if (isObject(raw.limit)) {
    const l = defined({
      context: tokens(raw.limit.context, MODEL_CONTEXT_WINDOW_RANGE),
      output: tokens(raw.limit.output, MODEL_OUTPUT_TOKENS_RANGE),
    });
    if (Object.keys(l).length > 0) limit = l;
  }
  if (!cost && !limit) return undefined;
  return defined({ cost, limit });
}

function apiOf(v: unknown): string | undefined {
  if (typeof v !== "string" || v.length > 2048 || !URL.canParse(v)) return undefined;
  return new URL(v).protocol === "https:" ? v : undefined;
}

/**
 * models.dev's `api.json` (untrusted) reduced to prices and limits: malformed providers, models
 * and values are dropped, never passed on. `providers` limits the list (the bundled snapshot).
 */
export function reducePriceList(raw: unknown, providers?: readonly string[]): PriceList {
  if (!isObject(raw)) return {};
  const out: Record<string, PriceListProvider> = {};
  const ids = Object.keys(raw)
    .filter((id) => ID.test(id) && (!providers || providers.includes(id)))
    .slice(0, MAX_PROVIDERS);
  for (const id of ids) {
    const p = raw[id];
    if (!isObject(p) || !isObject(p.models)) continue;
    const models: Record<string, PriceListModel> = {};
    for (const modelId of Object.keys(p.models).slice(0, MAX_MODELS_PER_PROVIDER)) {
      if (!ID.test(modelId)) continue;
      const m = reduceModel(p.models[modelId]);
      if (m) models[modelId] = m;
    }
    if (Object.keys(models).length === 0) continue;
    out[id] = defined({ api: apiOf(p.api), models });
  }
  return out;
}

/** Providers and models with a price, for the refresh's audit counts. */
export function countPriced(list: PriceList): { providers: number; models: number } {
  let providers = 0;
  let models = 0;
  for (const p of Object.values(list)) {
    const n = Object.values(p.models).filter((m) => m.cost).length;
    if (n > 0) providers += 1;
    models += n;
  }
  return { providers, models };
}

export interface ProviderRef {
  readonly id: string;
  readonly kind: ModelProviderKind;
  readonly baseUrl: string | null;
}

/**
 * The models.dev providers that may describe a Kaiju provider, best first: the vendor of its kind,
 * a models.dev provider with the same id, then any whose endpoint has the same host. A local
 * Ollama (no matching endpoint) has none: its models cost nothing.
 */
export function candidateProviders(list: PriceList, provider: ProviderRef): string[] {
  const out: string[] = [];
  const add = (id: string | undefined) => {
    if (id !== undefined && list[id] && !out.includes(id)) out.push(id);
  };
  add(KIND_PROVIDER[provider.kind]);
  if (provider.kind === "openai_compatible") add(provider.id);
  const host =
    provider.baseUrl && URL.canParse(provider.baseUrl)
      ? normalizeHost(new URL(provider.baseUrl).hostname)
      : null;
  if (host) {
    for (const [id, p] of Object.entries(list)) {
      if (p.api && normalizeHost(new URL(p.api).hostname) === host) add(id);
    }
  }
  return out;
}

/** Spellings of a provider's model id that models.dev may use, most exact first. */
function modelVariants(model: string): string[] {
  const v = [model];
  const strip = (s: string, prefix: string) => (s.startsWith(prefix) ? s.slice(prefix.length) : s);
  v.push(strip(model, "models/")); // Gemini's REST names
  v.push(model.replace(/-cloud$/, "")); // Ollama's cloud models pulled through a local daemon
  return [...new Set(v)];
}

function findModel(p: PriceListProvider, model: string): [string, PriceListModel] | undefined {
  for (const variant of modelVariants(model)) {
    const exact = p.models[variant];
    if (exact) return [variant, exact];
  }
  const lower = model.toLowerCase();
  return Object.entries(p.models).find(([id]) => id.toLowerCase() === lower);
}

/** The suggestion for a provider's model, or null when models.dev lists no price or limit. */
export function suggestPrices(
  list: PriceList,
  provider: ProviderRef,
  model: string,
): PriceSuggestion | null {
  for (const id of candidateProviders(list, provider)) {
    const p = list[id];
    const found = p ? findModel(p, model) : undefined;
    if (!found) continue;
    const [modelId, m] = found;
    const c = m.cost;
    const contextWindow = m.limit?.context ?? null;
    const maxOutput = m.limit?.output ?? null;
    return {
      provider: id,
      model: modelId,
      input_usd_per_mtok: c?.input ?? null,
      output_usd_per_mtok: c?.output ?? null,
      cache_read_usd_per_mtok: c?.cache_read ?? null,
      cache_write_usd_per_mtok: c?.cache_write ?? null,
      long_prompt: c?.tier
        ? {
            threshold_tokens: c.tier.size,
            input_usd_per_mtok: c.tier.input,
            output_usd_per_mtok: c.tier.output,
            cache_read_usd_per_mtok: c.tier.cache_read ?? null,
            cache_write_usd_per_mtok: c.tier.cache_write ?? null,
          }
        : null,
      context_window: contextWindow,
      // The catalog wants the output limit below the window (room for input).
      max_output_tokens:
        maxOutput !== null && contextWindow !== null && maxOutput >= contextWindow
          ? null
          : maxOutput,
    };
  }
  return null;
}

/** Parses a stored or bundled document; null when it is not one. */
export function parsePriceListDocument(raw: unknown): PriceListDocument | null {
  if (!isObject(raw) || typeof raw.fetched_at !== "string" || typeof raw.source !== "string") {
    return null;
  }
  if (Number.isNaN(Date.parse(raw.fetched_at))) return null;
  return {
    source: raw.source,
    fetched_at: raw.fetched_at,
    providers: reducePriceList(raw.providers),
  };
}
