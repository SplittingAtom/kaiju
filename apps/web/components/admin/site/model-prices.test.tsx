// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forbidNativeConfirm, renderSite, stubApi } from "../testing";
import { SiteModelsPage } from "./models-page";
import { SiteBudget } from "./site-budget";

/**
 * KOBE-977: Site console › Models: catalog prices (and a long-prompt tier) in the editor, suggested
 * prices from models.dev that prefill and wait for Save, "Unpriced" badges, the price list and
 * its refresh; and the budget warning for unpriced models.
 */
const T = "2026-12-14T10:00:00Z";
const PROVIDER = {
  id: "anthropic",
  kind: "anthropic",
  name: "Anthropic",
  base_url: null,
  allow_private_network: false,
  key_set: true,
  key_revision: 1,
  gateway_provider: "anthropic",
  created_at: T,
  updated_at: T,
};
const BASE_MODEL = {
  provider_id: "anthropic",
  label: null,
  input_modalities: ["text"],
  max_output_tokens: null,
  context_window: null,
  reasoning: false,
  cache_read_usd_per_mtok: null,
  cache_write_usd_per_mtok: null,
  long_prompt: null,
  created_at: T,
  updated_at: T,
};
const PRICED = {
  ...BASE_MODEL,
  alias: "sonnet",
  model: "claude-sonnet-4-6",
  gateway_model: "anthropic/claude-sonnet-4-6",
  input_usd_per_mtok: 3,
  output_usd_per_mtok: 15,
  long_prompt: {
    threshold_tokens: 200_000,
    input_usd_per_mtok: 6,
    output_usd_per_mtok: 22.5,
    cache_read_usd_per_mtok: null,
    cache_write_usd_per_mtok: null,
  },
};
const UNPRICED = {
  ...BASE_MODEL,
  alias: "haiku",
  model: "claude-haiku-4-5",
  gateway_model: "anthropic/claude-haiku-4-5",
  input_usd_per_mtok: null,
  output_usd_per_mtok: null,
};
const PRICE_LIST = {
  kind: "bundled",
  fetched_at: T,
  source: "https://models.dev/api.json",
  refresh: { available: false, reason: "host_not_allowed" },
};
const MODELS = (priceList: Record<string, unknown> = PRICE_LIST) => ({
  providers: [PROVIDER],
  catalog: [PRICED, UNPRICED],
  gateway: {
    desired_version: 1,
    synced_version: 1,
    in_sync: true,
    last_synced_at: T,
    last_attempt_at: T,
    last_error: null,
  },
  configured: true,
  price_list: priceList,
});
const SUGGESTION = {
  suggestion: {
    provider: "anthropic",
    model: "claude-haiku-4-5",
    input_usd_per_mtok: 1,
    output_usd_per_mtok: 5,
    cache_read_usd_per_mtok: 0.1,
    cache_write_usd_per_mtok: 1.25,
    long_prompt: null,
    context_window: 200_000,
    max_output_tokens: 64_000,
  },
  list: { kind: "bundled", fetched_at: T },
};
const SUGGEST_URL = (model: string) =>
  `GET /v1/site/models/price-suggestion?provider_id=anthropic&model=${encodeURIComponent(model)}`;

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const row = async (alias: string) =>
  within(await screen.findByRole("table", { name: /Catalog models/ })).getByRole("row", {
    name: new RegExp(alias),
  });

const bodyOf = (calls: ReturnType<typeof stubApi>, method: string, path: string) =>
  JSON.parse(
    String(calls.find((c) => c.method === method && c.url.endsWith(path))?.body ?? "null"),
  ) as Record<string, unknown> | null;

describe("site console: model prices", () => {
  it("shows prices, the long-prompt tier and an Unpriced badge, and warns about unpriced models", async () => {
    stubApi({ "GET /v1/site/models": [200, MODELS()] });
    renderSite(<SiteModelsPage />);
    const sonnet = await row("sonnet");
    expect(sonnet.textContent).toContain("$3 in · $15 out");
    expect(sonnet.textContent).toContain("Over 200,000 tokens: $6 in · $22.5 out");
    expect((await row("haiku")).textContent).toContain("Unpriced");
    const prices = screen.getByRole("region", { name: "Model prices" });
    expect(prices.textContent).toContain("1 catalog model is unpriced (haiku)");
    expect(prices.textContent).toContain("add models.dev to the Site egress ceiling");
    expect(within(prices).queryByRole("button", { name: "Refresh prices" })).toBeNull();
  });

  it("prefills a new model's prices from models.dev and saves them only with the model", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS()],
      [SUGGEST_URL("claude-haiku-4-5")]: [200, SUGGESTION],
      "POST /v1/site/models/catalog": [201, { model: { ...UNPRICED, alias: "small" } }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add a model" }));
    const form = await screen.findByRole("form", { name: "Add a catalog model" });
    await user.type(within(form).getByLabelText("Alias"), "small");
    await user.type(within(form).getByLabelText("Model"), "claude-haiku-4-5");
    await waitFor(() =>
      expect((within(form).getByLabelText("Input") as HTMLInputElement).value).toBe("1"),
    );
    expect((within(form).getByLabelText("Output") as HTMLInputElement).value).toBe("5");
    expect((within(form).getByLabelText(/Context window/) as HTMLInputElement).value).toBe(
      "200000",
    );
    expect(form.textContent).toContain("Prefilled from models.dev: check the prices, then save.");
    // Nothing is saved before the admin confirms.
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    await user.click(within(form).getByLabelText("Charge more for long prompts."));
    await user.type(within(form).getByLabelText("Above (prompt tokens)"), "200000");
    await user.type(within(form).getByLabelText("Long input"), "2");
    await user.type(within(form).getByLabelText("Long output"), "10");
    await user.click(within(form).getByRole("button", { name: "Add to catalog" }));
    await waitFor(() => expect(bodyOf(calls, "POST", "/catalog")).not.toBeNull());
    expect(bodyOf(calls, "POST", "/catalog")).toMatchObject({
      alias: "small",
      input_usd_per_mtok: 1,
      output_usd_per_mtok: 5,
      cache_read_usd_per_mtok: 0.1,
      cache_write_usd_per_mtok: 1.25,
      long_prompt: {
        threshold_tokens: 200_000,
        input_usd_per_mtok: 2,
        output_usd_per_mtok: 10,
        cache_read_usd_per_mtok: null,
        cache_write_usd_per_mtok: null,
      },
    });
  });

  it("applies a suggestion to an existing model on request and sends only what changed", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS()],
      [SUGGEST_URL("claude-haiku-4-5")]: [200, SUGGESTION],
      "PATCH /v1/site/models/catalog/haiku": [200, { model: UNPRICED }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(within(await row("haiku")).getByRole("button", { name: "Edit haiku" }));
    const form = screen.getByRole("form", { name: "Edit haiku" });
    // An edit never prefills by itself.
    const use = await within(form).findByRole("button", { name: "Use suggested prices" });
    expect((within(form).getByLabelText("Input") as HTMLInputElement).value).toBe("");
    await user.click(use);
    await user.click(within(form).getByRole("button", { name: "Save haiku" }));
    await waitFor(() => expect(bodyOf(calls, "PATCH", "/catalog/haiku")).not.toBeNull());
    expect(bodyOf(calls, "PATCH", "/catalog/haiku")).toEqual({
      input_usd_per_mtok: 1,
      output_usd_per_mtok: 5,
      cache_read_usd_per_mtok: 0.1,
      cache_write_usd_per_mtok: 1.25,
      context_window: 200_000,
      max_output_tokens: 64_000,
    });
  });

  it("removes a long-prompt tier with null", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS()],
      [SUGGEST_URL("claude-sonnet-4-6")]: [200, { ...SUGGESTION, suggestion: null }],
      "PATCH /v1/site/models/catalog/sonnet": [200, { model: PRICED }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(within(await row("sonnet")).getByRole("button", { name: "Edit sonnet" }));
    const form = screen.getByRole("form", { name: "Edit sonnet" });
    await user.click(within(form).getByLabelText("Charge more for long prompts."));
    await user.click(within(form).getByRole("button", { name: "Save sonnet" }));
    await waitFor(() =>
      expect(bodyOf(calls, "PATCH", "/catalog/sonnet")).toEqual({ long_prompt: null }),
    );
  });

  it("refreshes the price list when the site allows models.dev", async () => {
    const refreshed = { ...PRICE_LIST, kind: "refreshed", refresh: { available: true } };
    const calls = stubApi({
      "GET /v1/site/models": [
        [200, MODELS({ ...PRICE_LIST, refresh: { available: true } })],
        [200, MODELS(refreshed)],
      ],
      "POST /v1/site/models/price-list/refresh": [
        200,
        { providers: 24, models: 1277, price_list: refreshed },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Refresh prices" }));
    expect(await screen.findByText(/1,277 priced models from 24 providers/)).toBeTruthy();
    expect(calls.filter((c) => c.url.endsWith("/price-list/refresh"))).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Model prices" }).textContent).toContain(
        "models.dev list refreshed on",
      ),
    );
  });

  it("has no axe violations with the editor open (WCAG 2.1 A and AA)", async () => {
    stubApi({
      "GET /v1/site/models": [200, MODELS()],
      [SUGGEST_URL("claude-sonnet-4-6")]: [200, SUGGESTION],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(within(await row("sonnet")).getByRole("button", { name: "Edit sonnet" }));
    const form = await screen.findByRole("form", { name: "Edit sonnet" });
    const result = await axe.run(form.closest("[role=dialog]") ?? form, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("site budget: unpriced models", () => {
  it("warns that dollar budgets don't cap unpriced models", async () => {
    stubApi({
      "GET /v1/site/budget": [
        200,
        {
          monthly_usd: 100,
          daily_usd: null,
          monthly_tokens: null,
          daily_tokens: null,
          user_requests_per_minute: 60,
          updated_at: T,
          unpriced_models: ["haiku"],
        },
      ],
    });
    renderSite(<SiteBudget />);
    expect(
      await screen.findByText(/Dollar budgets don't cap an unpriced model \(haiku\)/),
    ).toBeTruthy();
  });
});
