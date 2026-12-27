import {
  asc,
  bumpModelsConfig,
  count,
  eq,
  gatewayProviderName,
  modelCatalog,
  modelGatewayState,
  modelProviders,
  providerKeyContext,
  sql,
  type KaijuDb,
  type KaijuTx,
  type ModelCapability,
  type ModelProviderKind,
  type SecretBox,
} from "@kaiju/db";
import { recordAudit } from "../audit/record.js";
import {
  MAX_CATALOG_ENTRIES,
  MAX_PROVIDERS,
  type AddCatalogInput,
  type AddProviderInput,
  type CatalogExpected,
  type LongPromptInput,
  type UpdateCatalogInput,
  type UpdateProviderInput,
} from "./schemas.js";
import {
  NO_THINKING,
  catalogThinking,
  checkCatalogThinking,
  policyOf,
  thinkingColumns,
  thinkingView,
  type ThinkingView,
} from "./thinking.js";
import { outputLimitProblem, type ModelTokenDefaults } from "./token-limits.js";

/**
 * Site model administration (spec D6, D8, D30; `/v1/site/models`): providers with their API
 * keys, and the model catalog. Every change is audited and bumps the gateway's desired version
 * with a change hint in the same transaction (the sync pushes it to Bifrost). API keys are sealed
 * before they reach the database and are never returned.
 */
export interface ProviderView {
  readonly id: string;
  readonly kind: ModelProviderKind;
  readonly name: string;
  readonly base_url: string | null;
  readonly allow_private_network: boolean;
  /** KOBE-1068: the gateway adds a prompt cache marker to calls that carry none (Anthropic). */
  readonly prompt_cache_auto_inject: boolean;
  /** Whether an API key is stored (the key itself is write-only). */
  readonly key_set: boolean;
  /** How many times the key was set or replaced. */
  readonly key_revision: number;
  /** Bifrost's provider name: sandboxes name models `<gateway_provider>/<model>`. */
  readonly gateway_provider: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CatalogView {
  readonly alias: string;
  readonly provider_id: string;
  readonly model: string;
  readonly label: string | null;
  /** What the model accepts as input: always `text`, plus `image` when it can see images. */
  readonly input_modalities: readonly string[];
  /** Output limit and context window in tokens (KOBE-259); null: the site default. */
  readonly max_output_tokens: number | null;
  readonly context_window: number | null;
  /** The model reasons before answering: it gets the higher default output limit. */
  readonly reasoning: boolean;
  /** KOBE-260: the thinking control, whether thinking is allowed, the default and maximum level. */
  readonly thinking: ThinkingView;
  /** The model id to send to the gateway (`<gateway provider>/<model>`). */
  readonly gateway_model: string;
  /** Dollars per million tokens (KOBE-43); null: not set (cache prices then use the input's). */
  readonly input_usd_per_mtok: number | null;
  readonly output_usd_per_mtok: number | null;
  readonly cache_read_usd_per_mtok: number | null;
  readonly cache_write_usd_per_mtok: number | null;
  /**
   * KOBE-977 (MP-6): prices for a prompt (input + cache tokens) above `threshold_tokens`; null:
   * one price for every prompt. Cache prices null: the normal cache price scaled by long input / input.
   */
  readonly long_prompt: LongPromptView | null;
  /** KOBE-1070: `chat`, or `transcription` (composer dictation's model; never in a picker). */
  readonly capability: ModelCapability;
  /** KOBE-1070: dollars per minute of audio (transcription models); null: not set. */
  readonly usd_per_audio_minute: number | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface LongPromptView {
  readonly threshold_tokens: number;
  readonly input_usd_per_mtok: number;
  readonly output_usd_per_mtok: number;
  readonly cache_read_usd_per_mtok: number | null;
  readonly cache_write_usd_per_mtok: number | null;
}

export interface GatewayStatusView {
  readonly desired_version: number;
  readonly synced_version: number;
  /** Bifrost reflects every committed change. */
  readonly in_sync: boolean;
  readonly last_synced_at: string | null;
  readonly last_attempt_at: string | null;
  readonly last_error: string | null;
}

type ProviderRow = typeof modelProviders.$inferSelect;
type CatalogRow = typeof modelCatalog.$inferSelect;

const providerView = (r: ProviderRow): ProviderView => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  base_url: r.baseUrl,
  allow_private_network: r.allowPrivateNetwork,
  prompt_cache_auto_inject: r.promptCacheAutoInject,
  key_set: r.apiKeyEnc !== null,
  key_revision: r.keyRevision,
  gateway_provider: gatewayProviderName(r.id, r.kind),
  created_at: r.createdAt.toISOString(),
  updated_at: r.updatedAt.toISOString(),
});

export const catalogView = (r: CatalogRow, kind: ModelProviderKind): CatalogView => ({
  alias: r.alias,
  provider_id: r.providerId,
  model: r.model,
  label: r.label,
  input_modalities: r.inputModalities,
  max_output_tokens: r.maxOutputTokens,
  context_window: r.contextWindow,
  reasoning: r.reasoning,
  thinking: thinkingView(catalogThinking(r)),
  gateway_model: `${gatewayProviderName(r.providerId, kind)}/${r.model}`,
  input_usd_per_mtok: r.inputUsdPerMtok,
  output_usd_per_mtok: r.outputUsdPerMtok,
  cache_read_usd_per_mtok: r.cacheReadUsdPerMtok,
  cache_write_usd_per_mtok: r.cacheWriteUsdPerMtok,
  long_prompt:
    r.longPromptTokens === null || r.longInputUsdPerMtok === null || r.longOutputUsdPerMtok === null
      ? null
      : {
          threshold_tokens: r.longPromptTokens,
          input_usd_per_mtok: r.longInputUsdPerMtok,
          output_usd_per_mtok: r.longOutputUsdPerMtok,
          cache_read_usd_per_mtok: r.longCacheReadUsdPerMtok,
          cache_write_usd_per_mtok: r.longCacheWriteUsdPerMtok,
        },
  capability: r.capability,
  usd_per_audio_minute: r.usdPerAudioMinute,
  created_at: r.createdAt.toISOString(),
  updated_at: r.updatedAt.toISOString(),
});

export async function listProviders(db: KaijuDb): Promise<ProviderView[]> {
  const rows = await db.select().from(modelProviders).orderBy(asc(modelProviders.id));
  return rows.map(providerView);
}

export async function listCatalog(db: KaijuDb): Promise<CatalogView[]> {
  const rows = await db
    .select({ entry: modelCatalog, kind: modelProviders.kind })
    .from(modelCatalog)
    .innerJoin(modelProviders, eq(modelProviders.id, modelCatalog.providerId))
    .orderBy(asc(modelCatalog.alias));
  return rows.map((r) => catalogView(r.entry, r.kind));
}

export async function gatewayStatus(db: KaijuDb): Promise<GatewayStatusView> {
  const [s] = await db.select().from(modelGatewayState);
  return {
    desired_version: s?.desiredVersion ?? 0,
    synced_version: s?.syncedVersion ?? 0,
    in_sync: (s?.syncedVersion ?? 0) >= (s?.desiredVersion ?? 1),
    last_synced_at: s?.lastSyncedAt?.toISOString() ?? null,
    last_attempt_at: s?.lastAttemptAt?.toISOString() ?? null,
    last_error: s?.lastError ?? null,
  };
}

/**
 * Where a provider's key may be sent (KOBE-40 review): a stored key is write-only, so moving it to
 * another endpoint must not be possible without re-entering it, vendor providers keep their
 * vendor's endpoint, and a key never travels over plain http. The operator switch
 * (`allowUnsafeEndpoints`, Helm only) lifts the last two for test installs.
 */
export interface EndpointPolicy {
  readonly allowUnsafeEndpoints: boolean;
}

export type EndpointProblem = "vendor_endpoint_fixed" | "insecure_endpoint";

const VENDOR_KINDS: readonly ModelProviderKind[] = ["openai", "anthropic", "gemini"];

export function endpointProblem(
  kind: ModelProviderKind,
  baseUrl: string | null,
  hasKey: boolean,
  policy: EndpointPolicy,
): EndpointProblem | undefined {
  if (policy.allowUnsafeEndpoints || baseUrl === null) return undefined;
  if (VENDOR_KINDS.includes(kind)) return "vendor_endpoint_fixed";
  if (hasKey && baseUrl.startsWith("http://")) return "insecure_endpoint";
  return undefined;
}

/** The host a provider's requests (and key) go to, for the audit log; null: the vendor default. */
export const endpointHost = (baseUrl: string | null): string | null =>
  baseUrl === null ? null : new URL(baseUrl).host;

export type AddProviderResult =
  | { readonly ok: true; readonly provider: ProviderView }
  | { readonly ok: false; readonly error: "exists" | "too_many" | EndpointProblem };

export async function addProvider(
  db: KaijuDb,
  box: SecretBox,
  input: AddProviderInput,
  userId: string,
  policy: EndpointPolicy,
): Promise<AddProviderResult> {
  const id = input.kind === "openai_compatible" ? (input.id ?? "") : input.kind;
  const baseUrl = input.base_url ?? null;
  const problem = endpointProblem(input.kind, baseUrl, input.api_key !== undefined, policy);
  if (problem) return { ok: false, error: problem };
  return db.transaction(async (tx) => {
    // Serializes concurrent adds so the cap holds (site-wide table, small).
    await tx.execute(sql`LOCK TABLE ${modelProviders} IN SHARE ROW EXCLUSIVE MODE`);
    const [existing] = await tx.select().from(modelProviders).where(eq(modelProviders.id, id));
    if (existing) return { ok: false, error: "exists" };
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(modelProviders);
    if (n >= MAX_PROVIDERS) return { ok: false, error: "too_many" };
    const revision = input.api_key ? 1 : 0;
    const [row] = await tx
      .insert(modelProviders)
      .values({
        id,
        kind: input.kind,
        name: input.name,
        baseUrl,
        allowPrivateNetwork: input.allow_private_network,
        promptCacheAutoInject: input.prompt_cache_auto_inject,
        apiKeyEnc: input.api_key ? box.seal(input.api_key, providerKeyContext(id, revision)) : null,
        keyRevision: revision,
        createdBy: userId,
      })
      .returning();
    await bumpModelsConfig(tx);
    await recordAudit(tx, {
      action: "models.provider.added",
      target: {
        providerId: id,
        kind: input.kind,
        keySet: input.api_key !== undefined,
        privateNetwork: input.allow_private_network,
        cacheMarks: input.prompt_cache_auto_inject,
        endpointHost: endpointHost(baseUrl),
      },
    });
    return { ok: true, provider: providerView(must(row)) };
  });
}

export type UpdateProviderResult =
  | { readonly ok: true; readonly provider: ProviderView }
  | {
      readonly ok: false;
      readonly error:
        | "not_found"
        | "key_required"
        | "base_url_required"
        | "key_required_for_new_endpoint"
        | "prompt_cache_not_supported"
        | EndpointProblem;
    };

export async function updateProvider(
  db: KaijuDb,
  box: SecretBox,
  id: string,
  input: UpdateProviderInput,
  policy: EndpointPolicy,
): Promise<UpdateProviderResult> {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(modelProviders)
      .where(eq(modelProviders.id, id))
      .for("update");
    if (!before) return { ok: false, error: "not_found" };
    if (input.api_key === null && VENDOR_KINDS.includes(before.kind)) {
      return { ok: false, error: "key_required" };
    }
    if (input.base_url === null && ["ollama", "openai_compatible"].includes(before.kind)) {
      return { ok: false, error: "base_url_required" };
    }
    const keyChanged = input.api_key !== undefined;
    const baseUrl = input.base_url === undefined ? before.baseUrl : input.base_url;
    const baseUrlChanged = baseUrl !== before.baseUrl;
    const hasKey = keyChanged ? input.api_key !== null : before.apiKeyEnc !== null;
    // A stored key never follows an endpoint change: whoever moves the endpoint re-enters the key.
    if (baseUrlChanged && hasKey && !keyChanged) {
      return { ok: false, error: "key_required_for_new_endpoint" };
    }
    const problem = endpointProblem(before.kind, baseUrl, hasKey, policy);
    if (problem && (baseUrlChanged || keyChanged)) return { ok: false, error: problem };
    const privateNetwork = input.allow_private_network ?? before.allowPrivateNetwork;
    const promptCache = input.prompt_cache_auto_inject ?? before.promptCacheAutoInject;
    if (promptCache && before.kind !== "anthropic") {
      return { ok: false, error: "prompt_cache_not_supported" };
    }
    const revision = keyChanged ? before.keyRevision + 1 : before.keyRevision;
    const [row] = await tx
      .update(modelProviders)
      .set({
        name: input.name ?? before.name,
        baseUrl,
        allowPrivateNetwork: privateNetwork,
        promptCacheAutoInject: promptCache,
        ...(keyChanged
          ? {
              apiKeyEnc: input.api_key
                ? box.seal(input.api_key, providerKeyContext(id, revision))
                : null,
              keyRevision: revision,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(modelProviders.id, id))
      .returning();
    await bumpModelsConfig(tx);
    await recordAudit(tx, {
      action: "models.provider.changed",
      target: {
        providerId: id,
        kind: before.kind,
        keyChanged,
        baseUrlChanged,
        privateNetwork,
        cacheMarks: promptCache,
        endpointHost: endpointHost(baseUrl),
      },
    });
    return { ok: true, provider: providerView(must(row)) };
  });
}

export type DeleteProviderResult = "deleted" | "not_found" | "in_use";

export async function deleteProvider(db: KaijuDb, id: string): Promise<DeleteProviderResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(modelProviders)
      .where(eq(modelProviders.id, id))
      .for("update");
    if (!row) return "not_found";
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(modelCatalog)
      .where(eq(modelCatalog.providerId, id));
    if (n > 0) return "in_use";
    await tx.delete(modelProviders).where(eq(modelProviders.id, id));
    await bumpModelsConfig(tx);
    await recordAudit(tx, {
      action: "models.provider.removed",
      target: { providerId: id, kind: row.kind },
    });
    return "deleted";
  });
}

/** The thinking settings do not fit the model (KOBE-260): the message says why. */
export interface ThinkingInvalid {
  readonly ok: false;
  readonly error: "thinking_invalid";
  readonly message: string;
}

/** The output limit does not fit the model's window (its own, else the default; KOBE-259). */
export interface OutputLimitTooLarge {
  readonly ok: false;
  readonly error: "output_limit_exceeds_context";
  readonly contextWindow: number;
}

export type AddCatalogResult =
  | { readonly ok: true; readonly entry: CatalogView }
  | {
      readonly ok: false;
      readonly error: "exists" | "provider_not_found" | "too_many" | "partial_prices";
    }
  | OutputLimitTooLarge
  | ThinkingInvalid;

interface Prices {
  readonly inputUsdPerMtok: number | null;
  readonly outputUsdPerMtok: number | null;
  readonly cacheReadUsdPerMtok: number | null;
  readonly cacheWriteUsdPerMtok: number | null;
  /** The long-prompt tier (KOBE-977); absent or null: none. */
  readonly longPromptTokens?: number | null;
  /** KOBE-1070: dollars per minute of audio. */
  readonly usdPerAudioMinute: number | null;
}

/** The long-prompt tier's columns (KOBE-977, MP-6). */
interface LongPriceColumns {
  readonly longPromptTokens: number | null;
  readonly longInputUsdPerMtok: number | null;
  readonly longOutputUsdPerMtok: number | null;
  readonly longCacheReadUsdPerMtok: number | null;
  readonly longCacheWriteUsdPerMtok: number | null;
}
const NO_LONG_PROMPT: LongPriceColumns = {
  longPromptTokens: null,
  longInputUsdPerMtok: null,
  longOutputUsdPerMtok: null,
  longCacheReadUsdPerMtok: null,
  longCacheWriteUsdPerMtok: null,
};

/** The tier's columns from a request: undefined keeps `before`, null removes it. */
function longPromptColumns(
  input: LongPromptInput | undefined,
  before: LongPriceColumns,
): LongPriceColumns {
  if (input === undefined) {
    return {
      longPromptTokens: before.longPromptTokens,
      longInputUsdPerMtok: before.longInputUsdPerMtok,
      longOutputUsdPerMtok: before.longOutputUsdPerMtok,
      longCacheReadUsdPerMtok: before.longCacheReadUsdPerMtok,
      longCacheWriteUsdPerMtok: before.longCacheWriteUsdPerMtok,
    };
  }
  if (input === null) return NO_LONG_PROMPT;
  return {
    longPromptTokens: input.threshold_tokens,
    longInputUsdPerMtok: input.input_usd_per_mtok,
    longOutputUsdPerMtok: input.output_usd_per_mtok,
    longCacheReadUsdPerMtok: input.cache_read_usd_per_mtok ?? null,
    longCacheWriteUsdPerMtok: input.cache_write_usd_per_mtok ?? null,
  };
}

type AllPrices = Prices & LongPriceColumns;

/**
 * The price-history row the catalog trigger just wrote for `alias` (KOBE-977), for the audit
 * event: the history holds the amounts.
 */
async function latestPriceId(tx: KaijuTx, alias: string): Promise<{ priceId?: string }> {
  const res = await tx.execute<{ id: string }>(
    sql`SELECT id FROM model_prices WHERE alias = ${alias}
         ORDER BY effective_from DESC, id DESC LIMIT 1`,
  );
  const id = res.rows[0]?.id;
  return id === undefined ? {} : { priceId: id };
}

const PRICE_COLUMNS = [
  "inputUsdPerMtok",
  "outputUsdPerMtok",
  "cacheReadUsdPerMtok",
  "cacheWriteUsdPerMtok",
  "longPromptTokens",
  "longInputUsdPerMtok",
  "longOutputUsdPerMtok",
  "longCacheReadUsdPerMtok",
  "longCacheWriteUsdPerMtok",
  "usdPerAudioMinute",
] as const;
const pricesDiffer = (a: AllPrices, b: AllPrices) => PRICE_COLUMNS.some((k) => a[k] !== b[k]);

/**
 * KOBE-43 review: prices come as a set: input and output together (one without the other would
 * leave every call unpriced), cache prices only on top of them, and a long-prompt tier (KOBE-977)
 * only on top of them too. A model without prices is capped by token budgets instead (KOBE-42).
 */
export function partialPrices(p: Prices): boolean {
  const base = [p.inputUsdPerMtok, p.outputUsdPerMtok].filter((v) => v !== null).length;
  const cache = p.cacheReadUsdPerMtok !== null || p.cacheWriteUsdPerMtok !== null;
  const long = p.longPromptTokens !== undefined && p.longPromptTokens !== null;
  return base === 1 || (base === 0 && (cache || long));
}

export async function addCatalogEntry(
  db: KaijuDb,
  input: AddCatalogInput,
  userId: string,
  tokenDefaults: ModelTokenDefaults,
): Promise<AddCatalogResult> {
  const limits = {
    maxOutputTokens: input.max_output_tokens ?? null,
    contextWindow: input.context_window ?? null,
  };
  const window = outputLimitProblem(limits.maxOutputTokens, limits.contextWindow, tokenDefaults);
  if (window !== undefined) {
    return { ok: false, error: "output_limit_exceeds_context", contextWindow: window };
  }
  return db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE ${modelCatalog} IN SHARE ROW EXCLUSIVE MODE`);
    const [provider] = await tx
      .select({ kind: modelProviders.kind })
      .from(modelProviders)
      .where(eq(modelProviders.id, input.provider_id))
      .for("share");
    if (!provider) return { ok: false, error: "provider_not_found" };
    const [existing] = await tx
      .select({ alias: modelCatalog.alias })
      .from(modelCatalog)
      .where(eq(modelCatalog.alias, input.alias));
    if (existing) return { ok: false, error: "exists" };
    const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(modelCatalog);
    if (n >= MAX_CATALOG_ENTRIES) return { ok: false, error: "too_many" };
    const prices: AllPrices = {
      inputUsdPerMtok: input.input_usd_per_mtok ?? null,
      outputUsdPerMtok: input.output_usd_per_mtok ?? null,
      cacheReadUsdPerMtok: input.cache_read_usd_per_mtok ?? null,
      cacheWriteUsdPerMtok: input.cache_write_usd_per_mtok ?? null,
      ...longPromptColumns(input.long_prompt, NO_LONG_PROMPT),
      usdPerAudioMinute: input.usd_per_audio_minute ?? null,
    };
    if (partialPrices(prices)) return { ok: false, error: "partial_prices" };
    const thinking = checkCatalogThinking(
      input.thinking === undefined ? undefined : policyOf(input.thinking, input.model),
      NO_THINKING,
      provider.kind,
      input.reasoning ?? false,
      input.model,
    );
    if (!thinking.ok) return thinking;
    const [row] = await tx
      .insert(modelCatalog)
      .values({
        alias: input.alias,
        providerId: input.provider_id,
        model: input.model,
        label: input.label ?? null,
        ...(input.input_modalities === undefined
          ? {}
          : { inputModalities: input.input_modalities }),
        ...prices,
        ...limits,
        reasoning: input.reasoning ?? false,
        capability: input.capability ?? "chat",
        ...thinkingColumns(thinking.policy),
        createdBy: userId,
      })
      .returning();
    await bumpModelsConfig(tx);
    await recordAudit(tx, {
      action: "models.catalog.changed",
      target: {
        alias: input.alias,
        change: "added",
        providerId: input.provider_id,
        model: input.model,
        pricesChanged: prices.inputUsdPerMtok !== null || prices.usdPerAudioMinute !== null,
        ...(await latestPriceId(tx, input.alias)),
        thinking: thinking.policy,
      },
    });
    return { ok: true, entry: catalogView(must(row), provider.kind) };
  });
}

export type UpdateCatalogResult =
  | { readonly ok: true; readonly entry: CatalogView }
  | {
      readonly ok: false;
      readonly error:
        "not_found" | "provider_not_found" | "partial_prices" | "changed_since_approval";
    }
  | OutputLimitTooLarge
  | ThinkingInvalid;

/** Whether every value the caller named is still the entry's (KOBE-622). */
function catalogMatches(row: CatalogRow, expected: CatalogExpected): boolean {
  const current: Required<CatalogExpected> = {
    label: row.label,
    input_usd_per_mtok: row.inputUsdPerMtok,
    output_usd_per_mtok: row.outputUsdPerMtok,
    max_output_tokens: row.maxOutputTokens,
    context_window: row.contextWindow,
  };
  return (Object.keys(expected) as (keyof CatalogExpected)[]).every(
    (k) => expected[k] === undefined || expected[k] === current[k],
  );
}

export async function updateCatalogEntry(
  db: KaijuDb,
  alias: string,
  input: UpdateCatalogInput,
  tokenDefaults: ModelTokenDefaults,
): Promise<UpdateCatalogResult> {
  return db.transaction(async (tx) => {
    const [before] = await tx
      .select()
      .from(modelCatalog)
      .where(eq(modelCatalog.alias, alias))
      .for("update");
    if (!before) return { ok: false, error: "not_found" };
    if (input.expected !== undefined && !catalogMatches(before, input.expected)) {
      return { ok: false, error: "changed_since_approval" };
    }
    const providerId = input.provider_id ?? before.providerId;
    const [provider] = await tx
      .select({ kind: modelProviders.kind })
      .from(modelProviders)
      .where(eq(modelProviders.id, providerId))
      .for("share");
    if (!provider) return { ok: false, error: "provider_not_found" };
    const prices: AllPrices = {
      inputUsdPerMtok: keep(input.input_usd_per_mtok, before.inputUsdPerMtok),
      outputUsdPerMtok: keep(input.output_usd_per_mtok, before.outputUsdPerMtok),
      cacheReadUsdPerMtok: keep(input.cache_read_usd_per_mtok, before.cacheReadUsdPerMtok),
      cacheWriteUsdPerMtok: keep(input.cache_write_usd_per_mtok, before.cacheWriteUsdPerMtok),
      ...longPromptColumns(input.long_prompt, before),
      usdPerAudioMinute: keep(input.usd_per_audio_minute, before.usdPerAudioMinute),
    };
    if (partialPrices(prices)) return { ok: false, error: "partial_prices" };
    const limits = {
      maxOutputTokens: keep(input.max_output_tokens, before.maxOutputTokens),
      contextWindow: keep(input.context_window, before.contextWindow),
    };
    const window = outputLimitProblem(limits.maxOutputTokens, limits.contextWindow, tokenDefaults);
    if (window !== undefined) {
      return { ok: false, error: "output_limit_exceeds_context", contextWindow: window };
    }
    const reasoning = input.reasoning ?? before.reasoning;
    const model = input.model ?? before.model;
    const thinking = checkCatalogThinking(
      input.thinking === undefined
        ? undefined
        : policyOf(input.thinking, model, catalogThinking(before)),
      catalogThinking(before),
      provider.kind,
      reasoning,
      model,
    );
    if (!thinking.ok) return thinking;
    const [row] = await tx
      .update(modelCatalog)
      .set({
        providerId,
        model,
        label: input.label === undefined ? before.label : input.label,
        inputModalities: input.input_modalities ?? before.inputModalities,
        ...prices,
        ...limits,
        reasoning,
        ...thinkingColumns(thinking.policy),
        updatedAt: new Date(),
      })
      .where(eq(modelCatalog.alias, alias))
      .returning();
    const entry = must(row);
    await bumpModelsConfig(tx);
    await recordAudit(tx, {
      action: "models.catalog.changed",
      target: {
        alias,
        change: "updated",
        providerId,
        model: entry.model,
        imageSupportChanged: entry.inputModalities.join() !== before.inputModalities.join(),
        limitsChanged:
          entry.maxOutputTokens !== before.maxOutputTokens ||
          entry.contextWindow !== before.contextWindow ||
          entry.reasoning !== before.reasoning,
        ...(JSON.stringify(catalogThinking(entry)) === JSON.stringify(catalogThinking(before))
          ? {}
          : { thinking: catalogThinking(entry) }),
        pricesChanged: pricesDiffer(entry, before),
        ...(pricesDiffer(entry, before) ? await latestPriceId(tx, alias) : {}),
      },
    });
    return { ok: true, entry: catalogView(entry, provider.kind) };
  });
}

/**
 * Removes an alias from the catalog; every team's enablement of it goes with it (FK cascade across
 * teams; `team_models` is behind RLS, so the event does not count them).
 */
export async function deleteCatalogEntry(db: KaijuDb, alias: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(modelCatalog)
      .where(eq(modelCatalog.alias, alias))
      .for("update");
    if (!row) return false;
    await tx.delete(modelCatalog).where(eq(modelCatalog.alias, alias));
    await bumpModelsConfig(tx);
    await recordAudit(tx, {
      action: "models.catalog.changed",
      target: { alias, change: "removed", providerId: row.providerId, model: row.model },
    });
    return true;
  });
}

/** An optional update field: undefined keeps the old value, null clears it. */
const keep = <T>(next: T | null | undefined, before: T | null): T | null =>
  next === undefined ? before : next;

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("model admin write returned no row");
  return value;
}
