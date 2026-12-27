/**
 * Site console: model providers and the catalog (`/v1/site/models`, site.models.manage;
 * KOBE-40 API, KOBE-44 UI). Provider keys are write-only: the API says only whether one is set.
 */
import type {
  BundledModelLogoId,
  ModelLogo,
  ModelLogoTarget,
  ThinkingPolicy,
} from "@kaiju/protocol";
import { apiRequest, type ApiResult } from "../../../api/client";

const enc = encodeURIComponent;
const BASE = "/v1/site/models";

export const PROVIDER_KINDS = [
  "openai",
  "anthropic",
  "gemini",
  "ollama",
  "openai_compatible",
] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];

export interface ModelProvider {
  readonly id: string;
  readonly kind: ProviderKind;
  readonly name: string;
  readonly baseUrl: string | null;
  readonly allowPrivateNetwork: boolean;
  /**
   * KOBE-1068: the gateway adds a prompt cache marker to calls that carry none (Anthropic
   * providers only; absent from an older server).
   */
  readonly promptCacheAutoInject?: boolean;
  /** Whether an API key is stored; the key itself is never returned. */
  readonly keySet: boolean;
  readonly keyRevision: number;
  readonly gatewayProvider: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** KOBE-892: the logo in effect (in the list only; absent from an older server). */
  readonly logo?: ModelLogo;
}

/** What a catalog model is for (KOBE-1070): chat, or composer dictation (transcription). */
export type ModelCapability = "chat" | "transcription";

export interface CatalogModel {
  readonly alias: string;
  readonly providerId: string;
  readonly model: string;
  readonly label: string | null;
  /** What the model accepts as input: always `text`, plus `image` when it can see images. */
  readonly inputModalities: readonly string[];
  /** `<gateway provider>/<model>`: what sandboxes send to the model gateway. */
  readonly gatewayModel: string;
  /** Output limit and context window in tokens (KOBE-259); null: the site default. */
  readonly maxOutputTokens: number | null;
  readonly contextWindow: number | null;
  /** The model reasons before answering: it gets the higher default output limit. */
  readonly reasoning: boolean;
  /**
   * KOBE-260: how the gateway sets its thinking (control), whether thinking may be on, the
   * default and the maximum level. Absent from an older server.
   */
  readonly thinking?: ThinkingPolicy;
  /**
   * Dollars per million tokens (KOBE-43); null: not set. Without input and output prices the
   * model is unpriced: its calls cost $0 and dollar budgets don't cap it (KOBE-977, MP-4).
   */
  readonly inputUsdPerMtok?: number | null;
  readonly outputUsdPerMtok?: number | null;
  readonly cacheReadUsdPerMtok?: number | null;
  readonly cacheWriteUsdPerMtok?: number | null;
  /** KOBE-977 (MP-6): prices above a prompt size; null: one price. Absent from an older server. */
  readonly longPrompt?: LongPromptPrices | null;
  /** KOBE-1070: `transcription` models are for dictation only; absent from an older server. */
  readonly capability?: ModelCapability;
  /** KOBE-1070: dollars per minute of audio (transcription models); null: not set. */
  readonly usdPerAudioMinute?: number | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** KOBE-892: the logo in effect (in the lists only; absent from an older server). */
  readonly logo?: ModelLogo;
}

/** A model's long-prompt tier: prices for a prompt above `thresholdTokens` (KOBE-977). */
export interface LongPromptPrices {
  readonly thresholdTokens: number;
  readonly inputUsdPerMtok: number;
  readonly outputUsdPerMtok: number;
  readonly cacheReadUsdPerMtok: number | null;
  readonly cacheWriteUsdPerMtok: number | null;
}

/** A catalog model's prices as the editor sends them (null clears one). */
export interface CatalogPrices {
  readonly inputUsdPerMtok?: number | null | undefined;
  readonly outputUsdPerMtok?: number | null | undefined;
  readonly cacheReadUsdPerMtok?: number | null | undefined;
  readonly cacheWriteUsdPerMtok?: number | null | undefined;
  /** null removes the tier; absent: unchanged (update) or none (add). */
  readonly longPrompt?: LongPromptPrices | null | undefined;
  /** KOBE-1070: dollars per minute of audio; null clears it. */
  readonly usdPerAudioMinute?: number | null | undefined;
}

/** Where price suggestions come from (KOBE-977, MP-3) and whether "Refresh prices" can run. */
export interface PriceListStatus {
  readonly kind: "bundled" | "refreshed";
  readonly fetchedAt: string;
  readonly source: string;
  readonly refresh: {
    readonly available: boolean;
    readonly reason?: "no_egress_proxy" | "host_not_allowed";
  };
}

/** What models.dev lists for a model: the editor prefills it, the admin confirms with Save. */
export interface PriceSuggestion {
  readonly provider: string;
  readonly model: string;
  readonly inputUsdPerMtok: number | null;
  readonly outputUsdPerMtok: number | null;
  readonly cacheReadUsdPerMtok: number | null;
  readonly cacheWriteUsdPerMtok: number | null;
  readonly longPrompt: LongPromptPrices | null;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
}

export interface PriceSuggestionResult {
  readonly suggestion: PriceSuggestion | null;
  readonly list: { readonly kind: "bundled" | "refreshed"; readonly fetchedAt: string };
}

/** What a model without its own limits gets (chart values; KOBE-259). */
export interface TokenDefaults {
  readonly maxOutputTokens: number;
  readonly reasoningMaxOutputTokens: number;
  readonly contextWindow: number;
}

export interface GatewayStatus {
  readonly desiredVersion: number;
  readonly syncedVersion: number;
  readonly inSync: boolean;
  readonly lastSyncedAt: string | null;
  readonly lastAttemptAt: string | null;
  readonly lastError: string | null;
}

export interface SiteModels {
  readonly providers: readonly ModelProvider[];
  readonly catalog: readonly CatalogModel[];
  readonly gateway: GatewayStatus;
  /** False when the site runs without the model gateway (no Bifrost settings). */
  readonly configured: boolean;
  /** Absent from an older server. */
  readonly tokenDefaults?: TokenDefaults;
  /** KOBE-977: the price list behind suggestions; absent from an older server. */
  readonly priceList?: PriceListStatus;
}

export interface NewProvider {
  readonly kind: ProviderKind;
  /** OpenAI-compatible endpoints only (vendor kinds are their own id). */
  readonly id?: string | undefined;
  readonly name: string;
  readonly baseUrl?: string | undefined;
  readonly apiKey?: string | undefined;
  readonly allowPrivateNetwork: boolean;
}

export interface ProviderChange {
  readonly name?: string | undefined;
  /** null clears it (vendor kinds). */
  readonly baseUrl?: string | null | undefined;
  /** A new key; null removes it (keyless kinds only). Absent: the stored key stays. */
  readonly apiKey?: string | null | undefined;
  readonly allowPrivateNetwork?: boolean | undefined;
  readonly promptCacheAutoInject?: boolean | undefined;
}

export interface CatalogEntryInput extends CatalogPrices {
  readonly alias: string;
  readonly providerId: string;
  readonly model: string;
  readonly label?: string | null | undefined;
  /** Sent as `["text", "image"]` or `["text"]`; absent: unchanged (update) or text only (add). */
  readonly inputModalities?: readonly string[] | undefined;
  /** null: the site default (KOBE-259); absent: unchanged (update) or the default (add). */
  readonly maxOutputTokens?: number | null | undefined;
  readonly contextWindow?: number | null | undefined;
  readonly reasoning?: boolean | undefined;
  /** KOBE-260: the whole thinking policy; absent: unchanged (update) or none (add). */
  readonly thinking?: ThinkingPolicy | undefined;
  /** KOBE-1070: set on add only (fixed afterwards); absent: chat. */
  readonly capability?: ModelCapability | undefined;
}

export type ModelDiscovery = "ok" | "failed" | "unknown";

/** What the gateway knows a provider serves (the catalog editor's model picker, KOBE-44). */
export interface ProviderModels {
  readonly providerId: string;
  readonly models: readonly string[];
  /** The models of `models` the provider reports as accepting images (KOBE-191). */
  readonly imageModels: readonly string[];
  readonly discovery: ModelDiscovery;
  /** The provider's failure reason (scrubbed by the server); null when none. */
  readonly detail: string | null;
  readonly truncated: boolean;
}

/** Drops undefined fields so PATCH bodies carry exactly what changed. */
function defined(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
}

const longPromptBody = (t: LongPromptPrices | null | undefined) =>
  t == null
    ? t
    : {
        threshold_tokens: t.thresholdTokens,
        input_usd_per_mtok: t.inputUsdPerMtok,
        output_usd_per_mtok: t.outputUsdPerMtok,
        cache_read_usd_per_mtok: t.cacheReadUsdPerMtok,
        cache_write_usd_per_mtok: t.cacheWriteUsdPerMtok,
      };

/** The price fields of a catalog body (snake case; undefined ones are dropped). */
const priceBody = (p: CatalogPrices) => ({
  input_usd_per_mtok: p.inputUsdPerMtok,
  output_usd_per_mtok: p.outputUsdPerMtok,
  cache_read_usd_per_mtok: p.cacheReadUsdPerMtok,
  cache_write_usd_per_mtok: p.cacheWriteUsdPerMtok,
  long_prompt: longPromptBody(p.longPrompt),
  usd_per_audio_minute: p.usdPerAudioMinute,
});

export function getSiteModels(): Promise<ApiResult<SiteModels>> {
  return apiRequest(BASE);
}

export async function addProvider(input: NewProvider): Promise<ApiResult<ModelProvider>> {
  const res = await apiRequest<{ provider: ModelProvider }>(`${BASE}/providers`, {
    method: "POST",
    json: defined({
      kind: input.kind,
      id: input.id,
      name: input.name,
      base_url: input.baseUrl,
      api_key: input.apiKey,
      allow_private_network: input.allowPrivateNetwork,
    }),
  });
  return res.ok ? { ...res, data: res.data.provider } : res;
}

export async function updateProvider(
  id: string,
  change: ProviderChange,
): Promise<ApiResult<ModelProvider>> {
  const res = await apiRequest<{ provider: ModelProvider }>(`${BASE}/providers/${enc(id)}`, {
    method: "PATCH",
    json: defined({
      name: change.name,
      base_url: change.baseUrl,
      api_key: change.apiKey,
      allow_private_network: change.allowPrivateNetwork,
      prompt_cache_auto_inject: change.promptCacheAutoInject,
    }),
  });
  return res.ok ? { ...res, data: res.data.provider } : res;
}

export function deleteProvider(id: string): Promise<ApiResult<void>> {
  return apiRequest(`${BASE}/providers/${enc(id)}`, { method: "DELETE" });
}

export async function addCatalogModel(input: CatalogEntryInput): Promise<ApiResult<CatalogModel>> {
  const res = await apiRequest<{ model: CatalogModel }>(`${BASE}/catalog`, {
    method: "POST",
    json: defined({
      alias: input.alias,
      provider_id: input.providerId,
      model: input.model,
      label: input.label ?? undefined,
      input_modalities: input.inputModalities,
      capability: input.capability,
      reasoning: input.reasoning,
      thinking: input.thinking,
      max_output_tokens: input.maxOutputTokens ?? undefined,
      context_window: input.contextWindow ?? undefined,
      ...priceBody({
        inputUsdPerMtok: input.inputUsdPerMtok ?? undefined,
        outputUsdPerMtok: input.outputUsdPerMtok ?? undefined,
        cacheReadUsdPerMtok: input.cacheReadUsdPerMtok ?? undefined,
        cacheWriteUsdPerMtok: input.cacheWriteUsdPerMtok ?? undefined,
        longPrompt: input.longPrompt ?? undefined,
        usdPerAudioMinute: input.usdPerAudioMinute ?? undefined,
      }),
    }),
  });
  return res.ok ? { ...res, data: res.data.model } : res;
}

export async function updateCatalogModel(
  alias: string,
  change: Partial<Omit<CatalogEntryInput, "alias">>,
): Promise<ApiResult<CatalogModel>> {
  const res = await apiRequest<{ model: CatalogModel }>(`${BASE}/catalog/${enc(alias)}`, {
    method: "PATCH",
    json: defined({
      provider_id: change.providerId,
      model: change.model,
      label: change.label,
      input_modalities: change.inputModalities,
      reasoning: change.reasoning,
      thinking: change.thinking,
      max_output_tokens: change.maxOutputTokens,
      context_window: change.contextWindow,
      ...priceBody(change),
    }),
  });
  return res.ok ? { ...res, data: res.data.model } : res;
}

export function deleteCatalogModel(alias: string): Promise<ApiResult<void>> {
  return apiRequest(`${BASE}/catalog/${enc(alias)}`, { method: "DELETE" });
}

/** The models the gateway already knows for a provider (no call to the provider). */
export function listProviderModels(id: string): Promise<ApiResult<ProviderModels>> {
  return apiRequest(`${BASE}/providers/${enc(id)}/models`);
}

/** Asks the gateway to list the provider's models now, with its key (audited). */
export function refreshProviderModels(id: string): Promise<ApiResult<ProviderModels>> {
  return apiRequest(`${BASE}/providers/${enc(id)}/models/refresh`, { method: "POST" });
}

/** KOBE-892: a provider's or catalog model's logo: another bundled icon. */
export function chooseModelLogo(
  target: ModelLogoTarget,
  id: string,
  icon: BundledModelLogoId,
): Promise<ApiResult<{ readonly logo: ModelLogo }>> {
  return apiRequest(`${BASE}/logos/${target}/${enc(id)}`, { method: "PUT", json: { icon } });
}

/** KOBE-892: uploads a PNG or SVG logo (the server checks type, size and SVG content). */
export function uploadModelLogo(
  target: ModelLogoTarget,
  id: string,
  file: File,
): Promise<ApiResult<{ readonly logo: ModelLogo }>> {
  const form = new FormData();
  form.append("file", file, file.name);
  return apiRequest(`${BASE}/logos/${target}/${enc(id)}/file`, { method: "PUT", form });
}

/** KOBE-892: back to the automatic logo. */
export function resetModelLogo(
  target: ModelLogoTarget,
  id: string,
): Promise<ApiResult<{ readonly logo: ModelLogo }>> {
  return apiRequest(`${BASE}/logos/${target}/${enc(id)}`, { method: "DELETE" });
}

/** KOBE-977: what models.dev lists for a provider's model (prefill only; nothing is saved). */
export function getPriceSuggestion(
  providerId: string,
  model: string,
): Promise<ApiResult<PriceSuggestionResult>> {
  return apiRequest(`${BASE}/price-suggestion?provider_id=${enc(providerId)}&model=${enc(model)}`);
}

/** KOBE-977 (MP-3): fetches models.dev through the egress proxy (audited). */
export function refreshPriceList(): Promise<
  ApiResult<{
    readonly providers: number;
    readonly models: number;
    readonly priceList: PriceListStatus;
  }>
> {
  return apiRequest(`${BASE}/price-list/refresh`, { method: "POST" });
}
