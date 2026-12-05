import { describe, expect, it } from "vitest";
import {
  BUNDLED_MODEL_LOGOS,
  bundledModelLogoIdSchema,
  bundledModelLogoUrl,
  matchModelFamily,
  matchProvider,
  modelLogoSchema,
  resolveModelLogo,
  resolveProviderLogo,
  uploadedModelLogoUrl,
  type ModelLogoProvider,
} from "./model-logos.js";

/** KOBE-892: the automatic logo of a model (family first, then provider, then the default). */
describe("matchModelFamily", () => {
  it.each([
    ["claude-sonnet-4.5", "claude"],
    ["anthropic/claude-3-haiku", "claude"],
    ["gpt-5.1", "openai"],
    ["gpt-oss:120b", "openai"],
    ["o3-mini", "openai"],
    ["o1", "openai"],
    ["gemini-2.5-pro", "gemini"],
    ["gemma3:4b", "gemma"],
    ["embeddinggemma", "gemma"],
    ["llama3.3:70b", "meta"],
    ["meta-llama/Llama-3.1-8B-Instruct", "meta"],
    ["codellama", "meta"],
    ["llava:13b", "llava"],
    ["mistral-large-latest", "mistral"],
    ["mixtral-8x7b", "mistral"],
    ["devstral", "mistral"],
    ["qwen3.5:9b", "qwen"],
    ["qwen/qwen3-coder", "qwen"],
    ["qwen3-embedding:0.6b", "qwen"],
    ["qwq", "qwen"],
    ["deepseek-r1", "deepseek"],
    ["deepseek-r1-distill-qwen-32b", "deepseek"],
    ["kimi-k2.7-code:cloud", "kimi"],
    ["moonshot-v1-8k", "kimi"],
    ["glm-5.3", "zhipu"],
    ["command-r-plus", "cohere"],
    ["grok-4", "grok"],
    ["phi4", "microsoft"],
    ["llama-3.1-nemotron-70b", "nvidia"],
    ["minimax-m2", "minimax"],
    ["sonar-pro", "perplexity"],
    ["granite3.3", "ibm"],
    ["hermes3", "nousresearch"],
    ["yi-34b", "yi"],
    ["GLM-5.3", "zhipu"],
  ])("%s → %s", (id, expected) => {
    expect(matchModelFamily(id)).toBe(expected);
  });

  it.each(["nomic-embed-text", "my-model", "", "  ", "megaphone", "telemetry", "kimono"])(
    "%j has no family",
    (id) => {
      expect(matchModelFamily(id)).toBeNull();
    },
  );
});

const provider = (p: Partial<ModelLogoProvider>): ModelLogoProvider => ({
  id: "x",
  kind: "openai_compatible",
  name: "X",
  baseUrl: null,
  ...p,
});

describe("matchProvider", () => {
  it("names the vendor kinds", () => {
    expect(matchProvider(provider({ id: "anthropic", kind: "anthropic" }))).toBe("anthropic");
    expect(matchProvider(provider({ id: "openai", kind: "openai" }))).toBe("openai");
    expect(matchProvider(provider({ id: "gemini", kind: "gemini" }))).toBe("gemini");
    expect(matchProvider(provider({ id: "ollama", kind: "ollama" }))).toBe("ollama");
  });

  it("reads an OpenAI-compatible endpoint's id, name and address", () => {
    expect(matchProvider(provider({ id: "ollama", name: "Ollama Cloud" }))).toBe("ollama");
    expect(
      matchProvider(
        provider({ id: "mac-mini", name: "Mac mini", baseUrl: "http://10.0.0.2:11434/v1" }),
      ),
    ).toBe("ollama");
    expect(
      matchProvider(
        provider({ id: "or", name: "Router", baseUrl: "https://openrouter.ai/api/v1" }),
      ),
    ).toBe("openrouter");
    expect(
      matchProvider(provider({ id: "vllm", name: "Lab vLLM", baseUrl: "http://vllm:8000/v1" })),
    ).toBeNull();
  });
});

describe("resolveProviderLogo / resolveModelLogo", () => {
  const anthropic = provider({ id: "anthropic", kind: "anthropic" });
  const lab = provider({ id: "lab", name: "Lab" });

  it("a provider: its override, else its match, else the default", () => {
    expect(resolveProviderLogo(anthropic)).toEqual({ source: "matched", icon: "anthropic" });
    expect(resolveProviderLogo(lab)).toEqual({ source: "default" });
    expect(resolveProviderLogo(lab, { bundled: "huggingface" })).toEqual({
      source: "chosen",
      icon: "huggingface",
    });
    expect(resolveProviderLogo(anthropic, { sha256: "a".repeat(64), url: "/u" })).toEqual({
      source: "uploaded",
      url: "/u",
    });
  });

  it("a model: its override, then its family (model id, then alias), then the provider, then the default", () => {
    const labLogo = resolveProviderLogo(lab);
    const chosenLab = resolveProviderLogo(lab, { bundled: "nvidia" });
    const uploadedLab = resolveProviderLogo(lab, { sha256: "b".repeat(64), url: "/p" });
    expect(resolveModelLogo({ alias: "fast", model: "claude-haiku-4.5" }, labLogo)).toEqual({
      source: "matched",
      icon: "claude",
    });
    expect(resolveModelLogo({ alias: "qwen-local", model: "custom-7b" }, labLogo)).toEqual({
      source: "matched",
      icon: "qwen",
    });
    expect(resolveModelLogo({ alias: "fast", model: "custom" }, chosenLab)).toEqual({
      source: "provider",
      icon: "nvidia",
    });
    expect(resolveModelLogo({ alias: "fast", model: "custom" }, uploadedLab)).toEqual({
      source: "provider",
      url: "/p",
    });
    expect(resolveModelLogo({ alias: "fast", model: "custom" }, labLogo)).toEqual({
      source: "default",
    });
    expect(
      resolveModelLogo({ alias: "fast", model: "claude-haiku-4.5" }, labLogo, {
        bundled: "openai",
      }),
    ).toEqual({ source: "chosen", icon: "openai" });
  });
});

describe("the bundled set", () => {
  it("has unique ids that the schema accepts, and nothing else", () => {
    const ids = BUNDLED_MODEL_LOGOS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(bundledModelLogoIdSchema.safeParse(id).success).toBe(true);
    expect(bundledModelLogoIdSchema.safeParse("../etc/passwd").success).toBe(false);
    expect(bundledModelLogoIdSchema.safeParse("default").success).toBe(false);
  });

  it("builds the URLs", () => {
    expect(bundledModelLogoUrl("claude")).toBe("/model-logos/claude.svg");
    expect(uploadedModelLogoUrl("model", "a/b", "f".repeat(64))).toBe(
      `/v1/model-logos/model/a%2Fb?v=${"f".repeat(64)}`,
    );
    expect(modelLogoSchema.safeParse({ source: "matched", icon: "claude" }).success).toBe(true);
    expect(modelLogoSchema.safeParse({ source: "matched", icon: "nope" }).success).toBe(false);
  });
});
