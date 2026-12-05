import { z } from "zod";

/**
 * Model and provider logos (KOBE-892). Kaiju ships a set of AI provider and model-family icons
 * (LobeHub's `@lobehub/icons-static-svg`, MIT; the files under `apps/web/public/model-logos/`,
 * served by the web, never fetched from the internet). A model's logo is found automatically:
 * its model id's family first (`claude-*` Claude, `gpt-*` OpenAI, `qwen*` Qwen ...), then its
 * provider's logo (the provider kind, or for an OpenAI-compatible endpoint hints in its id, name
 * and address), then a neutral default. A site admin may override a provider's or a model's logo
 * with another bundled icon or an uploaded file (`model_logos`).
 *
 * The logos are trademarks of their owners, shown only to identify each provider or model.
 */

/** A bundled icon: its file under `/model-logos/`, what it names, and how it is drawn. */
export interface BundledModelLogo {
  readonly id: string;
  readonly label: string;
  /**
   * One colour (`currentColor`): the web draws it in the text colour (a CSS mask), so it shows in
   * both themes. Otherwise it keeps its own colours (an image).
   */
  readonly mono: boolean;
}

const logo = (id: string, label: string, mono = false): BundledModelLogo => ({ id, label, mono });

/** Every bundled icon, by label; the files are `/model-logos/<id>.svg`. */
export const BUNDLED_MODEL_LOGOS = [
  logo("alibaba", "Alibaba"),
  logo("anthropic", "Anthropic", true),
  logo("arcee", "Arcee"),
  logo("azure", "Azure"),
  logo("baichuan", "Baichuan"),
  logo("bedrock", "Amazon Bedrock"),
  logo("cerebras", "Cerebras", true),
  logo("claude", "Claude"),
  logo("cohere", "Cohere"),
  logo("deepseek", "DeepSeek"),
  logo("doubao", "Doubao"),
  logo("fireworks", "Fireworks AI"),
  logo("gemini", "Gemini"),
  logo("gemma", "Gemma"),
  logo("google", "Google"),
  logo("grok", "Grok", true),
  logo("groq", "Groq", true),
  logo("huggingface", "Hugging Face"),
  logo("hunyuan", "Hunyuan"),
  logo("ibm", "IBM (Granite)", true),
  logo("internlm", "InternLM"),
  logo("jina", "Jina AI", true),
  logo("kimi", "Kimi", true),
  logo("liquid", "Liquid AI", true),
  logo("llava", "LLaVA"),
  logo("lmstudio", "LM Studio", true),
  logo("meta", "Meta (Llama)"),
  logo("microsoft", "Microsoft (Phi)"),
  logo("minimax", "MiniMax"),
  logo("mistral", "Mistral AI"),
  logo("moonshot", "Moonshot AI", true),
  logo("nousresearch", "Nous Research", true),
  logo("nvidia", "NVIDIA"),
  logo("ollama", "Ollama", true),
  logo("openai", "OpenAI", true),
  logo("openrouter", "OpenRouter", true),
  logo("perplexity", "Perplexity"),
  logo("qwen", "Qwen"),
  logo("stepfun", "StepFun"),
  logo("together", "Together AI"),
  logo("voyage", "Voyage AI"),
  logo("xai", "xAI", true),
  logo("yi", "Yi", true),
  logo("zai", "Z.ai", true),
  logo("zhipu", "Zhipu (GLM)"),
] as const satisfies readonly BundledModelLogo[];

export type BundledModelLogoId = (typeof BUNDLED_MODEL_LOGOS)[number]["id"];

const BY_ID: ReadonlyMap<string, BundledModelLogo> = new Map(
  BUNDLED_MODEL_LOGOS.map((l) => [l.id, l]),
);

export function bundledModelLogo(id: string): BundledModelLogo | undefined {
  return BY_ID.get(id);
}

export const bundledModelLogoIdSchema = z.enum(
  BUNDLED_MODEL_LOGOS.map((l) => l.id) as [BundledModelLogoId, ...BundledModelLogoId[]],
);

/** Where the web serves a bundled icon. */
export const bundledModelLogoUrl = (id: string): string => `/model-logos/${id}.svg`;

/** Upload limits for an override (the server checks them; the database repeats them). */
export const MODEL_LOGO_MAX_BYTES = 256 * 1024;
export const MODEL_LOGO_MAX_SIDE_PX = 512;
export const MODEL_LOGO_CONTENT_TYPES = ["image/png", "image/svg+xml"] as const;
export type ModelLogoContentType = (typeof MODEL_LOGO_CONTENT_TYPES)[number];

/** What an override is set on: a provider (by id) or a catalog model (by alias). */
export const MODEL_LOGO_TARGETS = ["provider", "model"] as const;
export type ModelLogoTarget = (typeof MODEL_LOGO_TARGETS)[number];
export const modelLogoTargetSchema = z.enum(MODEL_LOGO_TARGETS);

/** The URL of an uploaded override (served by the server to any signed-in user). */
export const uploadedModelLogoUrl = (target: ModelLogoTarget, id: string, sha256: string): string =>
  `/v1/model-logos/${target}/${encodeURIComponent(id)}?v=${sha256}`;

/**
 * Where a logo comes from: the item's own upload or chosen icon, the automatic match, the
 * provider's logo (models only), or the neutral default.
 */
export const MODEL_LOGO_SOURCES = ["uploaded", "chosen", "matched", "provider", "default"] as const;
export type ModelLogoSource = (typeof MODEL_LOGO_SOURCES)[number];

/**
 * The logo in effect: a bundled icon (`icon`), an uploaded file (`url`), or neither (the
 * default, drawn by the web).
 */
export interface ModelLogo {
  readonly source: ModelLogoSource;
  readonly icon?: BundledModelLogoId;
  readonly url?: string;
}

export const modelLogoSchema = z.strictObject({
  source: z.enum(MODEL_LOGO_SOURCES),
  icon: bundledModelLogoIdSchema.optional(),
  url: z.string().min(1).max(2048).optional(),
});

/** A site admin's override (bundled icon or upload), as stored. */
export type ModelLogoOverride =
  | { readonly bundled: BundledModelLogoId }
  | { readonly sha256: string; readonly url: string };

/**
 * Model families by model id, in order (a more specific pattern before a general one: a
 * DeepSeek distill of Qwen is DeepSeek, Nemotron on Llama is NVIDIA). Each pattern starts at the
 * beginning of the id or after a separator (`/`, `:`, `.`, `_`, `-`).
 */
const FAMILIES: readonly (readonly [RegExp, BundledModelLogoId])[] = [
  [/claude/, "claude"],
  [/deepseek/, "deepseek"],
  [/nemotron|nvidia/, "nvidia"],
  [/gpt|chatgpt|o[134](?:-|$)|openai|dall-?e|whisper|davinci|babbage/, "openai"],
  [/gemini/, "gemini"],
  [/gemma|codegemma|medgemma|embeddinggemma/, "gemma"],
  [/palm|bison/, "google"],
  [/llava|bakllava/, "llava"],
  [/llama|codellama|meta-llama/, "meta"],
  [/mistral|mixtral|codestral|devstral|magistral|ministral|pixtral|voxtral/, "mistral"],
  [/qwen|qwq/, "qwen"],
  [/kimi|moonshot/, "kimi"],
  [/glm|chatglm|zhipu|codegeex/, "zhipu"],
  [/command|cohere|aya/, "cohere"],
  [/grok/, "grok"],
  [/phi|wizardlm|microsoft/, "microsoft"],
  [/minimax|abab/, "minimax"],
  [/sonar|pplx|perplexity/, "perplexity"],
  [/granite|ibm/, "ibm"],
  [/hermes|nous/, "nousresearch"],
  [/lfm|liquid/, "liquid"],
  [/baichuan/, "baichuan"],
  [/yi(?:-|$)|01-ai/, "yi"],
  [/internlm/, "internlm"],
  [/hunyuan/, "hunyuan"],
  [/doubao|seed-/, "doubao"],
  [/step-?\d|stepfun/, "stepfun"],
  [/jina/, "jina"],
  [/voyage/, "voyage"],
  [/arcee/, "arcee"],
];

const FAMILY_PATTERNS = FAMILIES.map(
  ([re, id]) => [new RegExp(`(?:^|[/:._-])(?:${re.source})`), id] as const,
);

/** The bundled icon of a model id's family (`claude-sonnet-4.5`, `qwen/qwen3-coder`), or null. */
export function matchModelFamily(modelId: string): BundledModelLogoId | null {
  const id = modelId.trim().toLowerCase();
  if (id === "") return null;
  for (const [re, logoId] of FAMILY_PATTERNS) if (re.test(id)) return logoId;
  return null;
}

/** The provider kinds (mirrors `MODEL_PROVIDER_KINDS` in `@kaiju/db`). */
export type ModelLogoProviderKind = "openai" | "anthropic" | "gemini" | "ollama" | "openai_compatible";

const KIND_LOGOS: Readonly<Record<Exclude<ModelLogoProviderKind, "openai_compatible">, BundledModelLogoId>> =
  { openai: "openai", anthropic: "anthropic", gemini: "gemini", ollama: "ollama" };

/** Hints for an OpenAI-compatible endpoint, searched in its id, name and address, in order. */
const ENDPOINT_HINTS: readonly (readonly [RegExp, BundledModelLogoId])[] = [
  [/ollama|:11434(?:\/|$)/, "ollama"],
  [/openrouter/, "openrouter"],
  [/groq/, "groq"],
  [/together/, "together"],
  [/fireworks/, "fireworks"],
  [/deepseek/, "deepseek"],
  [/mistral/, "mistral"],
  [/perplexity/, "perplexity"],
  [/x\.ai|xai/, "xai"],
  [/huggingface|hf\.co/, "huggingface"],
  [/lm-?studio|:1234(?:\/|$)/, "lmstudio"],
  [/azure/, "azure"],
  [/bedrock|amazonaws/, "bedrock"],
  [/nvidia/, "nvidia"],
  [/cohere/, "cohere"],
  [/moonshot/, "moonshot"],
  [/bigmodel|zhipu/, "zhipu"],
  [/z\.ai/, "zai"],
  [/cerebras/, "cerebras"],
  [/dashscope|aliyun|alibaba/, "alibaba"],
  [/anthropic/, "anthropic"],
  [/openai/, "openai"],
  [/googleapis|google/, "google"],
];

export interface ModelLogoProvider {
  readonly id: string;
  readonly kind: ModelLogoProviderKind;
  readonly name: string;
  readonly baseUrl: string | null;
}

/** The bundled icon a provider gets automatically, or null (the default). */
export function matchProvider(provider: ModelLogoProvider): BundledModelLogoId | null {
  if (provider.kind !== "openai_compatible") return KIND_LOGOS[provider.kind];
  const text = [provider.id, provider.name, provider.baseUrl ?? ""].join(" ").toLowerCase();
  for (const [re, logoId] of ENDPOINT_HINTS) if (re.test(text)) return logoId;
  return null;
}

function overridden(override: ModelLogoOverride): ModelLogo {
  return "bundled" in override
    ? { source: "chosen", icon: override.bundled }
    : { source: "uploaded", url: override.url };
}

/** A provider's logo: its override, else its automatic match, else the default. */
export function resolveProviderLogo(
  provider: ModelLogoProvider,
  override?: ModelLogoOverride,
): ModelLogo {
  if (override) return overridden(override);
  const icon = matchProvider(provider);
  return icon ? { source: "matched", icon } : { source: "default" };
}

/**
 * A model's logo: its own override; else its family, by the provider's model id and then its
 * alias; else its provider's logo (unless that is the default); else the default.
 */
export function resolveModelLogo(
  model: { readonly alias: string; readonly model: string },
  providerLogo: ModelLogo,
  override?: ModelLogoOverride,
): ModelLogo {
  if (override) return overridden(override);
  const icon = matchModelFamily(model.model) ?? matchModelFamily(model.alias);
  if (icon) return { source: "matched", icon };
  if (providerLogo.source === "default") return { source: "default" };
  const { icon: providerIcon, url } = providerLogo;
  return {
    source: "provider",
    ...(providerIcon ? { icon: providerIcon } : {}),
    ...(url ? { url } : {}),
  };
}
