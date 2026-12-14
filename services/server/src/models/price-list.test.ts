import { describe, expect, it } from "vitest";
import {
  candidateProviders,
  countPriced,
  parsePriceListDocument,
  reducePriceList,
  suggestPrices,
} from "./price-list.js";
import { bundledPriceList } from "./price-list-store.js";

/** KOBE-977: the models.dev list (untrusted) reduced, and suggestions matched on provider + model. */
const RAW = {
  anthropic: {
    id: "anthropic",
    models: {
      "claude-sonnet-4-5": {
        cost: {
          input: 3,
          output: 15,
          cache_read: 0.3,
          cache_write: 3.75,
          tiers: [
            {
              input: 6,
              output: 22.5,
              cache_read: 0.6,
              cache_write: 7.5,
              tier: { type: "context", size: 200_000 },
            },
          ],
        },
        limit: { context: 1_000_000, output: 64_000 },
      },
      "no-price": { limit: { context: 8_192 } },
      "bad-price": { cost: { input: -1, output: "x" } },
    },
  },
  google: {
    models: { "gemini-2.5-pro": { cost: { input: 1.25, output: 10 }, limit: { output: 65_536 } } },
  },
  "ollama-cloud": {
    api: "https://ollama.com/v1",
    models: { "gpt-oss:120b": { cost: { input: 0.1, output: 0.5 } } },
  },
  deepseek: {
    api: "https://api.deepseek.com",
    models: { "deepseek-chat": { cost: { input: 0.28, output: 0.42, cache_read: 0.028 } } },
  },
  "bad provider id!": { models: { m: { cost: { input: 1, output: 1 } } } },
  junk: "not an object",
};

const list = reducePriceList(RAW);

describe("reducePriceList", () => {
  it("keeps prices, one context tier and limits; drops malformed values and ids", () => {
    expect(list.anthropic?.models["claude-sonnet-4-5"]).toEqual({
      cost: {
        input: 3,
        output: 15,
        cache_read: 0.3,
        cache_write: 3.75,
        tier: { size: 200_000, input: 6, output: 22.5, cache_read: 0.6, cache_write: 7.5 },
      },
      limit: { context: 1_000_000, output: 64_000 },
    });
    expect(list.anthropic?.models["no-price"]).toEqual({ limit: { context: 8_192 } });
    expect(list.anthropic?.models["bad-price"]).toBeUndefined();
    expect(Object.keys(list)).not.toContain("bad provider id!");
    expect(Object.keys(list)).not.toContain("junk");
  });

  it("limits the list to the named providers (the bundled snapshot)", () => {
    expect(Object.keys(reducePriceList(RAW, ["google"]))).toEqual(["google"]);
  });

  it("refuses prices above the catalog's ceiling and non-https endpoints", () => {
    const out = reducePriceList({
      p: { api: "http://x.test", models: { m: { cost: { input: 20_000, output: 1 } } } },
      q: { api: "javascript:alert(1)", models: { m: { cost: { input: 1, output: 1 } } } },
    });
    expect(out.p).toBeUndefined();
    expect(out.q).toEqual({ models: { m: { cost: { input: 1, output: 1 } } } });
  });

  it("counts priced providers and models", () => {
    expect(countPriced(list)).toEqual({ providers: 4, models: 4 });
  });
});

describe("suggestPrices", () => {
  it("matches a vendor kind on its models.dev provider and the model id", () => {
    const s = suggestPrices(
      list,
      { id: "anthropic", kind: "anthropic", baseUrl: null },
      "claude-sonnet-4-5",
    );
    expect(s).toEqual({
      provider: "anthropic",
      model: "claude-sonnet-4-5",
      input_usd_per_mtok: 3,
      output_usd_per_mtok: 15,
      cache_read_usd_per_mtok: 0.3,
      cache_write_usd_per_mtok: 3.75,
      long_prompt: {
        threshold_tokens: 200_000,
        input_usd_per_mtok: 6,
        output_usd_per_mtok: 22.5,
        cache_read_usd_per_mtok: 0.6,
        cache_write_usd_per_mtok: 7.5,
      },
      context_window: 1_000_000,
      max_output_tokens: 64_000,
    });
  });

  it("maps Gemini to google and accepts its models/ prefix", () => {
    const s = suggestPrices(
      list,
      { id: "gemini", kind: "gemini", baseUrl: null },
      "models/gemini-2.5-pro",
    );
    expect(s).toMatchObject({ provider: "google", input_usd_per_mtok: 1.25, long_prompt: null });
  });

  it("matches an Ollama or OpenAI-compatible provider by its endpoint's host or its id", () => {
    const cloud = { id: "ollama", kind: "ollama", baseUrl: "https://ollama.com" } as const;
    expect(suggestPrices(list, cloud, "gpt-oss:120b")?.provider).toBe("ollama-cloud");
    expect(suggestPrices(list, cloud, "gpt-oss:120b-cloud")?.model).toBe("gpt-oss:120b");
    const byId = { id: "deepseek", kind: "openai_compatible", baseUrl: "https://x.test" } as const;
    expect(suggestPrices(list, byId, "deepseek-chat")?.cache_read_usd_per_mtok).toBe(0.028);
  });

  it("suggests nothing for a local model or an unknown id", () => {
    const local = {
      id: "ollama",
      kind: "ollama",
      baseUrl: "http://192.168.1.10:11434",
    } as const;
    expect(candidateProviders(list, local)).toEqual([]);
    expect(suggestPrices(list, local, "gpt-oss:120b")).toBeNull();
    expect(
      suggestPrices(list, { id: "openai", kind: "openai", baseUrl: null }, "gpt-4o"),
    ).toBeNull();
  });

  it("matches the model id case-insensitively", () => {
    const s = suggestPrices(
      list,
      { id: "anthropic", kind: "anthropic", baseUrl: null },
      "Claude-Sonnet-4-5",
    );
    expect(s?.model).toBe("claude-sonnet-4-5");
  });

  it("suggests limits without prices when models.dev has no price", () => {
    const s = suggestPrices(
      list,
      { id: "anthropic", kind: "anthropic", baseUrl: null },
      "no-price",
    );
    expect(s).toMatchObject({ input_usd_per_mtok: null, context_window: 8_192 });
  });
});

describe("price list documents", () => {
  it("parses a stored document and refuses anything else", () => {
    const doc = parsePriceListDocument({
      source: "https://models.dev/api.json",
      fetched_at: "2026-12-14T00:00:00.000Z",
      providers: RAW,
    });
    expect(doc?.providers.anthropic).toBeDefined();
    expect(parsePriceListDocument({ fetched_at: "nope", source: "x", providers: {} })).toBeNull();
    expect(parsePriceListDocument("x")).toBeNull();
  });

  it("bundles a snapshot with the vendors' current models", () => {
    const bundled = bundledPriceList();
    expect(bundled.source).toBe("https://models.dev/api.json");
    expect(Object.keys(bundled.providers)).toEqual(
      expect.arrayContaining(["anthropic", "openai", "google"]),
    );
    expect(countPriced(bundled.providers).models).toBeGreaterThan(50);
  });
});
