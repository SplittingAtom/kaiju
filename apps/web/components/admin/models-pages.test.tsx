// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import { SiteModelsPage } from "./site/models-page";
import { TeamModelsPage } from "./team/models-page";
import {
  forbidNativeConfirm,
  TEAM,
  answerConfirm,
  renderSite,
  renderTeam,
  stubApi,
  summary,
  type RecordedCall,
} from "./testing";

/** KOBE-44: site Models and providers, team Models (over KOBE-40's API, snake_case wire). */
const T = "2026-10-03T10:00:00Z";
const OLLAMA = {
  id: "ollama",
  kind: "ollama",
  name: "Ollama Cloud",
  base_url: "https://ollama.com",
  allow_private_network: false,
  key_set: true,
  key_revision: 1,
  gateway_provider: "ollama",
  created_at: T,
  updated_at: T,
};
const KIMI = {
  alias: "kimi",
  provider_id: "ollama",
  model: "kimi-k2.7-code",
  label: "Kimi K2.7 Code",
  gateway_model: "ollama/kimi-k2.7-code",
  input_modalities: ["text"],
  max_output_tokens: null,
  context_window: null,
  reasoning: false,
  created_at: T,
  updated_at: T,
};
const IN_SYNC = {
  desired_version: 4,
  synced_version: 4,
  in_sync: true,
  last_synced_at: T,
  last_attempt_at: T,
  last_error: null,
};
/** The site's defaults for models without their own limits (chart values; KOBE-259). */
const TOKEN_DEFAULTS = {
  max_output_tokens: 16_384,
  reasoning_max_output_tokens: 32_768,
  context_window: 128_000,
};
const MODELS = {
  providers: [OLLAMA],
  catalog: [KIMI],
  gateway: IN_SYNC,
  configured: true,
  token_defaults: TOKEN_DEFAULTS,
};
const NO = { control: "none", allowed: false, default: null, max: null, lowest: "off" };
const LISTED = {
  provider_id: "ollama",
  models: ["glm-5.3", "kimi-k2.7-code"],
  image_models: ["kimi-k2.7-code"],
  discovery: "ok",
  detail: null,
  truncated: false,
};

const bodyOf = (call: RecordedCall | undefined) =>
  JSON.parse(String(must(call).body)) as Record<string, unknown>;

type User = ReturnType<typeof userEvent.setup>;

/** The Providers tab (KOBE-974: Models is selected first). */
async function providersTab(user: User) {
  await user.click(await screen.findByRole("tab", { name: "Providers" }));
}

/** The + by the Providers heading opens the add form in the side panel (KOBE-997). */
async function openAddProvider(user: User) {
  await providersTab(user);
  await user.click(must(screen.getAllByRole("button", { name: "Add a provider" })[0]));
  return screen.findByRole("form", { name: "Add a provider" });
}

async function openAddModel(user: User) {
  await user.click(must((await screen.findAllByRole("button", { name: "Add a model" }))[0]));
  return screen.findByRole("form", { name: "Add a catalog model" });
}

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

describe("site: models and providers", () => {
  it("shows providers with only whether a key is set, the catalog, and the gateway in sync", async () => {
    const calls = stubApi({ "GET /v1/site/models": [200, MODELS] });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    // Models is the first tab, selected when the page opens (KOBE-974).
    const models = await screen.findByRole("tab", { name: "Models" });
    expect(models.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("heading", { name: "Models (1)" })).toBeTruthy();
    const catalog = screen.getByRole("table", { name: /Catalog models/ });
    expect(within(catalog).getByRole("row", { name: /kimi/ }).textContent).toContain(
      "ollama/kimi-k2.7-code",
    );
    expect(screen.queryByRole("table", { name: /Providers/ })).toBeNull();
    expect(screen.getByText("In sync: the gateway has every change.")).toBeTruthy();
    await providersTab(user);
    expect(window.location.search).toBe("?tab=providers");
    expect(screen.getByRole("heading", { name: "Providers (1)" })).toBeTruthy();
    const providers = screen.getByRole("table", { name: /Providers/ });
    const row = within(providers).getByRole("row", { name: /Ollama Cloud/ });
    expect(row.textContent).toContain("https://ollama.com");
    expect(row.textContent).toContain("Set (revision 1)");
    await user.click(screen.getByRole("tab", { name: "Models" }));
    expect(window.location.search).toBe("");
    expect(calls.every((c) => !c.headers.has("x-kaiju-team"))).toBe(true);
  });

  it("shows a failing gateway sync with its last error", async () => {
    stubApi({
      "GET /v1/site/models": [
        200,
        {
          ...MODELS,
          gateway: {
            ...IN_SYNC,
            synced_version: 3,
            in_sync: false,
            last_error: "bifrost_unreachable",
          },
        },
      ],
    });
    renderSite(<SiteModelsPage />);
    expect(await screen.findByText(/Not in sync: the last attempt/)).toBeTruthy();
    expect(screen.getByText("bifrost_unreachable")).toBeTruthy();
  });

  it("adds Ollama Cloud with its endpoint and key (write-only)", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, { ...MODELS, providers: [], catalog: [] }],
      "POST /v1/site/models/providers": [201, { provider: OLLAMA }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await openAddProvider(user);
    await user.selectOptions(within(form).getByLabelText("Kind"), "ollama");
    const name = within(form).getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "Ollama Cloud");
    await user.type(within(form).getByLabelText("Base URL"), "https://ollama.com");
    const key = within(form).getByLabelText("API key (optional)");
    expect(key.getAttribute("type")).toBe("password");
    await user.type(key, "sk-cloud-key");
    await user.click(within(form).getByRole("button", { name: "Add provider" }));
    expect(await screen.findByText(/Added Ollama Cloud/)).toBeTruthy();
    expect(bodyOf(calls.find((c) => c.method === "POST"))).toEqual({
      kind: "ollama",
      name: "Ollama Cloud",
      base_url: "https://ollama.com",
      api_key: "sk-cloud-key",
      allow_private_network: false,
    });
  });

  it("asks for an id for OpenAI-compatible endpoints and offers vendor kinds once", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS],
      "POST /v1/site/models/providers": [
        201,
        { provider: { ...OLLAMA, id: "vllm", kind: "openai_compatible", name: "vLLM" } },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await openAddProvider(user);
    const kind = within(form).getByLabelText("Kind");
    expect(within(kind).getByRole("option", { name: "Ollama (added)" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.selectOptions(kind, "openai_compatible");
    await user.type(within(form).getByLabelText("ID"), "vllm");
    await user.type(within(form).getByLabelText("Base URL"), "http://vllm.models:8000");
    await user.click(within(form).getByLabelText(/Allow private network/));
    await user.click(within(form).getByRole("button", { name: "Add provider" }));
    await screen.findByText(/Added vLLM/);
    expect(bodyOf(calls.find((c) => c.method === "POST"))).toEqual({
      kind: "openai_compatible",
      id: "vllm",
      name: "OpenAI-compatible endpoint",
      base_url: "http://vllm.models:8000",
      allow_private_network: true,
    });
  });

  it("changing a keyed provider's endpoint requires the key again, and says why", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS],
      "PATCH /v1/site/models/providers/ollama": [200, { provider: OLLAMA }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await providersTab(user);
    await user.click(await screen.findByRole("button", { name: "Edit Ollama Cloud" }));
    const form = screen.getByRole("form", { name: "Edit Ollama Cloud" });
    const url = within(form).getByLabelText("Base URL");
    await user.clear(url);
    await user.type(url, "https://eu.ollama.com");
    const save = within(form).getByRole("button", { name: "Save Ollama Cloud" });
    expect(save).toHaveProperty("disabled", true);
    expect(within(form).getByRole("alert").textContent).toMatch(/Enter the API key again/);
    await user.type(within(form).getByLabelText("New API key (optional)"), "sk-new");
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    await screen.findByText(/Saved Ollama Cloud/);
    expect(bodyOf(calls.find((c) => c.method === "PATCH"))).toEqual({
      base_url: "https://eu.ollama.com",
      api_key: "sk-new",
    });
  });

  it("shows the server's refusal (key_required_for_new_endpoint) as it is", async () => {
    stubApi({
      "GET /v1/site/models": [200, MODELS],
      "PATCH /v1/site/models/providers/ollama": [
        400,
        {
          code: "key_required_for_new_endpoint",
          message: "Changing the endpoint needs the API key again (send api_key with base_url).",
        },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await providersTab(user);
    await user.click(await screen.findByRole("button", { name: "Edit Ollama Cloud" }));
    const form = screen.getByRole("form", { name: "Edit Ollama Cloud" });
    await user.click(within(form).getByLabelText(/Allow private network/));
    await user.click(within(form).getByRole("button", { name: "Save Ollama Cloud" }));
    expect((await screen.findAllByRole("alert")).at(0)?.textContent).toMatch(
      /Changing the endpoint needs the API key again/,
    );
  });

  it("turns on gateway prompt caching for an Anthropic provider only (KOBE-1068)", async () => {
    const ANTHROPIC = {
      ...OLLAMA,
      id: "anthropic",
      kind: "anthropic",
      name: "Anthropic",
      base_url: null,
      gateway_provider: "anthropic",
      prompt_cache_auto_inject: false,
    };
    const calls = stubApi({
      "GET /v1/site/models": [200, { ...MODELS, providers: [OLLAMA, ANTHROPIC] }],
      "PATCH /v1/site/models/providers/anthropic": [
        200,
        { provider: { ...ANTHROPIC, prompt_cache_auto_inject: true } },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await providersTab(user);
    await user.click(await screen.findByRole("button", { name: "Edit Anthropic" }));
    const form = screen.getByRole("form", { name: "Edit Anthropic" });
    const box = within(form).getByLabelText("Gateway prompt caching");
    expect(box).toHaveProperty("checked", false);
    await user.click(box);
    await user.click(within(form).getByRole("button", { name: "Save Anthropic" }));
    await screen.findByText(/Saved Anthropic/);
    expect(bodyOf(calls.find((c) => c.method === "PATCH"))).toEqual({
      prompt_cache_auto_inject: true,
    });
    // Other kinds have no such setting.
    await user.click(await screen.findByRole("button", { name: "Edit Ollama Cloud" }));
    const ollama = screen.getByRole("form", { name: "Edit Ollama Cloud" });
    expect(within(ollama).queryByLabelText("Gateway prompt caching")).toBeNull();
  });

  it("adds a catalog model picked from the provider's list, and asks the provider again", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, { ...MODELS, catalog: [] }],
      "GET /v1/site/models/providers/ollama/models": [
        200,
        { ...LISTED, models: [], discovery: "unknown" },
      ],
      "POST /v1/site/models/providers/ollama/models/refresh": [200, LISTED],
      "POST /v1/site/models/catalog": [
        201,
        {
          model: {
            ...KIMI,
            alias: "glm",
            model: "glm-5.3",
            label: null,
            gateway_model: "ollama/glm-5.3",
          },
        },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await openAddModel(user);
    expect(await within(form).findByText(/No models listed yet/)).toBeTruthy();
    await user.click(within(form).getByRole("button", { name: "Ask the provider for its models" }));
    expect(await within(form).findByText(/2 models available/)).toBeTruthy();
    const options = [...form.querySelectorAll("datalist option")].map((o) =>
      o.getAttribute("value"),
    );
    expect(options).toEqual(["glm-5.3", "kimi-k2.7-code"]);
    await user.type(within(form).getByLabelText("Alias"), "glm");
    await user.type(within(form).getByLabelText("Model"), "glm-5.3");
    await user.click(within(form).getByRole("button", { name: "Add to catalog" }));
    expect(await screen.findByText(/Published glm \(ollama\/glm-5.3\)/)).toBeTruthy();
    expect(bodyOf(calls.find((c) => c.method === "POST" && c.url.endsWith("/catalog")))).toEqual({
      alias: "glm",
      provider_id: "ollama",
      model: "glm-5.3",
    });
  });

  it("prefills image input from what the provider reports, and the admin can change it (KOBE-191)", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, { ...MODELS, catalog: [] }],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "POST /v1/site/models/catalog": [201, { model: { ...KIMI, alias: "see" } }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await openAddModel(user);
    await within(form).findByText(/2 models available/);
    const images = within(form).getByLabelText(/Accepts images/) as HTMLInputElement;
    expect(images.checked).toBe(false);
    await user.type(within(form).getByLabelText("Alias"), "see");
    await user.type(within(form).getByLabelText("Model"), "kimi-k2.7-code");
    expect(images.checked).toBe(true); // the provider says it takes images
    await user.click(within(form).getByRole("button", { name: "Add to catalog" }));
    await screen.findByText(/Published see/);
    expect(bodyOf(calls.find((c) => c.method === "POST" && c.url.endsWith("/catalog")))).toEqual({
      alias: "see",
      provider_id: "ollama",
      model: "kimi-k2.7-code",
      input_modalities: ["text", "image"],
    });
  });

  it("an admin's own choice is not overridden by the provider's hint", async () => {
    stubApi({
      "GET /v1/site/models": [200, { ...MODELS, catalog: [] }],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await openAddModel(user);
    await within(form).findByText(/2 models available/);
    const images = within(form).getByLabelText(/Accepts images/) as HTMLInputElement;
    await user.click(images);
    await user.click(images); // explicitly off
    await user.type(within(form).getByLabelText("Model"), "kimi-k2.7-code");
    expect(images.checked).toBe(false);
  });

  it("shows which models take images and changes it on edit", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [
        200,
        {
          ...MODELS,
          catalog: [KIMI, { ...KIMI, alias: "eye", input_modalities: ["text", "image"] }],
        },
      ],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "PATCH /v1/site/models/catalog/kimi": [
        200,
        { model: { ...KIMI, input_modalities: ["text", "image"] } },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const catalog = await screen.findByRole("table", { name: /Catalog models/ });
    expect(within(catalog).getByRole("row", { name: /eye/ }).textContent).toContain("Text, images");
    expect(within(catalog).getByRole("row", { name: /^kimi/ }).textContent).not.toContain(
      "Text, images",
    );
    await user.click(screen.getByRole("button", { name: "Edit kimi" }));
    const form = screen.getByRole("form", { name: "Edit kimi" });
    await user.click(within(form).getByLabelText(/Accepts images/));
    await user.click(within(form).getByRole("button", { name: "Save kimi" }));
    await screen.findByText(/Saved kimi/);
    expect(bodyOf(calls.find((c) => c.method === "PATCH"))).toEqual({
      input_modalities: ["text", "image"],
    });
  });

  it("shows each model's output limit and context window, and the site default when unset (KOBE-259)", async () => {
    stubApi({
      "GET /v1/site/models": [
        200,
        {
          ...MODELS,
          catalog: [
            KIMI,
            { ...KIMI, alias: "glm", reasoning: true },
            { ...KIMI, alias: "big", max_output_tokens: 65_536, context_window: 200_000 },
          ],
        },
      ],
    });
    renderSite(<SiteModelsPage />);
    const catalog = await screen.findByRole("table", { name: /Catalog models/ });
    const row = (name: RegExp) => within(catalog).getByRole("row", { name }).textContent;
    expect(row(/^kimi/)).toContain("Output 16,384 (site default)");
    expect(row(/^kimi/)).toContain("Window 128,000 (site default)");
    expect(row(/^glm/)).toContain("Output 32,768 (reasoning default)");
    expect(row(/^glm/)).toContain("Reasons");
    expect(row(/^big/)).toContain("Output 65,536");
    expect(row(/^big/)).not.toContain("Output 65,536 (");
    expect(row(/^big/)).toContain("Window 200,000");
  });

  it("renders entries from an older server without limits (rolling upgrade, KOBE-259)", async () => {
    const { max_output_tokens: _m, context_window: _c, reasoning: _r, ...old } = KIMI;
    const { token_defaults: _d, ...oldModels } = MODELS;
    stubApi({ "GET /v1/site/models": [200, { ...oldModels, catalog: [old] }] });
    renderSite(<SiteModelsPage />);
    const catalog = await screen.findByRole("table", { name: /Catalog models/ });
    expect(within(catalog).getByRole("row", { name: /^kimi/ }).textContent).toContain(
      "Output — (site default)",
    );
  });

  it("sets a model's limits and reasoning flag, and clears them back to the defaults (KOBE-259)", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [
        200,
        { ...MODELS, catalog: [KIMI, { ...KIMI, alias: "big", max_output_tokens: 65_536 }] },
      ],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "PATCH /v1/site/models/catalog/kimi": [200, { model: { ...KIMI, reasoning: true } }],
      "PATCH /v1/site/models/catalog/big": [200, { model: { ...KIMI, alias: "big" } }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit kimi" }));
    let form = screen.getByRole("form", { name: "Edit kimi" });
    const output = within(form).getByLabelText(/Output limit/);
    expect(output.getAttribute("placeholder")).toBe("Site default: 16,384");
    await user.click(within(form).getByLabelText(/Reasons before answering/));
    // The empty field now stands for the reasoning default.
    expect(output.getAttribute("placeholder")).toBe("Site default: 32,768");
    await user.type(output, "65536");
    await user.type(within(form).getByLabelText(/Context window/), "200000");
    await user.click(within(form).getByRole("button", { name: "Save kimi" }));
    await screen.findByText(/Saved kimi/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/catalog/kimi")))).toEqual({
      reasoning: true,
      max_output_tokens: 65_536,
      context_window: 200_000,
    });

    await user.click(await screen.findByRole("button", { name: "Edit big" }));
    form = screen.getByRole("form", { name: "Edit big" });
    await user.clear(within(form).getByLabelText(/Output limit/));
    await user.click(within(form).getByRole("button", { name: "Save big" }));
    await screen.findByText(/Saved big/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/catalog/big")))).toEqual({
      max_output_tokens: null,
    });
  });

  it("sets a reasoning model's thinking control, allowance and levels (KOBE-260)", async () => {
    const NONE = { control: "none", allowed: false, default: null, max: null, lowest: "off" };
    const EFFORT = {
      control: "reasoning_effort",
      allowed: true,
      default: "low",
      max: "medium",
      lowest: "off",
    };
    const calls = stubApi({
      "GET /v1/site/models": [
        200,
        {
          ...MODELS,
          catalog: [
            { ...KIMI, reasoning: true, thinking: NONE },
            { ...KIMI, alias: "glm", reasoning: true, thinking: EFFORT },
          ],
        },
      ],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "PATCH /v1/site/models/catalog/kimi": [200, { model: { ...KIMI, thinking: EFFORT } }],
      "PATCH /v1/site/models/catalog/glm": [200, { model: { ...KIMI, alias: "glm" } }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    // The table says what applies.
    const catalog = await screen.findByRole("table", { name: /Catalog models/ });
    expect(within(catalog).getByRole("row", { name: /glm/ }).textContent).toContain(
      "Thinking low, up to medium",
    );
    await user.click(screen.getByRole("button", { name: "Edit kimi" }));
    let form = screen.getByRole("form", { name: "Edit kimi" });
    const control = within(form).getByLabelText("How the gateway sets it");
    // Only the controls an Ollama provider takes: never guessed from the model's name.
    expect(
      within(control)
        .getAllByRole("option")
        .map((o) => o.getAttribute("value")),
    ).toEqual(["none", "reasoning_effort"]);
    await user.selectOptions(control, "reasoning_effort");
    expect((within(form).getByLabelText("Allow thinking") as HTMLInputElement).checked).toBe(true);
    await user.selectOptions(
      within(form).getByLabelText("Highest level people may pick"),
      "medium",
    );
    await user.click(within(form).getByRole("button", { name: "Save kimi" }));
    await screen.findByText(/Saved kimi/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/catalog/kimi")))).toEqual({
      thinking: EFFORT,
    });

    // Thinking off for every run; then the reasoning flag off takes the control with it.
    await user.click(await screen.findByRole("button", { name: "Edit glm" }));
    form = screen.getByRole("form", { name: "Edit glm" });
    await user.click(within(form).getByLabelText("Allow thinking"));
    expect(within(form).queryByLabelText("Default level")).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Save glm" }));
    await screen.findByText(/Saved glm/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/catalog/glm")))).toEqual({
      thinking: {
        control: "reasoning_effort",
        allowed: false,
        default: null,
        max: null,
        lowest: "off",
      },
    });
  });

  it("marks a model that cannot turn thinking off; known families are fixed (KOBE-260 S2)", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [
        200,
        {
          ...MODELS,
          catalog: [
            { ...KIMI, reasoning: true, thinking: { ...NO, lowest: "off" } },
            { ...KIMI, alias: "o3", model: "o3", reasoning: true, thinking: NO },
          ],
        },
      ],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "PATCH /v1/site/models/catalog/kimi": [200, { model: KIMI }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit kimi" }));
    const form = screen.getByRole("form", { name: "Edit kimi" });
    await user.selectOptions(
      within(form).getByLabelText("How the gateway sets it"),
      "reasoning_effort",
    );
    const canOff = within(form).getByLabelText(
      "The model can turn thinking off",
    ) as HTMLInputElement;
    expect(canOff.checked).toBe(true);
    await user.click(canOff);
    expect(form.textContent).toContain("Off uses the lowest level (low)");
    // Off is not a default any more; Allow thinking stays on.
    const def = within(form).getByLabelText("Default level");
    expect(
      within(def)
        .getAllByRole("option")
        .map((o) => o.getAttribute("value")),
    ).not.toContain("off");
    await user.click(within(form).getByRole("button", { name: "Save kimi" }));
    await screen.findByText(/Saved/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/catalog/kimi")))).toEqual({
      thinking: {
        control: "reasoning_effort",
        allowed: true,
        default: "low",
        max: "high",
        lowest: "low",
      },
    });
    // o3 is known not to turn thinking off: the box is fixed.
    await user.click(screen.getByRole("button", { name: "Edit o3" }));
    const o3 = screen.getByRole("form", { name: "Edit o3" });
    await user.selectOptions(
      within(o3).getByLabelText("How the gateway sets it"),
      "reasoning_effort",
    );
    const fixed = within(o3).getByLabelText("The model can turn thinking off") as HTMLInputElement;
    expect([fixed.checked, fixed.disabled]).toEqual([false, true]);
  });

  it("drops the thinking control with the reasoning flag (KOBE-260)", async () => {
    const EFFORT = {
      control: "reasoning_effort",
      allowed: true,
      default: "low",
      max: "high",
      lowest: "off",
    };
    const calls = stubApi({
      "GET /v1/site/models": [
        200,
        { ...MODELS, catalog: [{ ...KIMI, reasoning: true, thinking: EFFORT }] },
      ],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "PATCH /v1/site/models/catalog/kimi": [200, { model: KIMI }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit kimi" }));
    const form = screen.getByRole("form", { name: "Edit kimi" });
    await user.click(within(form).getByLabelText(/Reasons before answering/));
    expect(within(form).queryByLabelText("How the gateway sets it")).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Save kimi" }));
    await screen.findByText(/Saved kimi/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/catalog/kimi")))).toEqual({
      reasoning: false,
      thinking: { control: "none", allowed: false, default: null, max: null, lowest: "off" },
    });
  });

  it("adds a model with its own limits; empty fields keep the site defaults (KOBE-259)", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, { ...MODELS, catalog: [] }],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "POST /v1/site/models/catalog": [201, { model: { ...KIMI, alias: "glm" } }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await openAddModel(user);
    await user.type(within(form).getByLabelText("Alias"), "glm");
    await user.type(within(form).getByLabelText("Model"), "glm-5.3");
    await user.click(within(form).getByLabelText(/Reasons before answering/));
    await user.type(within(form).getByLabelText(/Context window/), "200000");
    await user.click(within(form).getByRole("button", { name: "Add to catalog" }));
    await screen.findByText(/Published glm/);
    expect(bodyOf(calls.find((c) => c.method === "POST"))).toEqual({
      alias: "glm",
      provider_id: "ollama",
      model: "glm-5.3",
      reasoning: true,
      context_window: 200_000,
    });
  });

  it("explains a provider that refused to list its models; the id can still be typed", async () => {
    stubApi({
      "GET /v1/site/models": [200, { ...MODELS, catalog: [] }],
      "GET /v1/site/models/providers/ollama/models": [
        200,
        { ...LISTED, models: [], discovery: "failed", detail: "401 unauthorized" },
      ],
    });
    renderSite(<SiteModelsPage />);
    await openAddModel(userEvent.setup());
    expect(
      await screen.findByText(/The provider refused to list its models: 401 unauthorized/),
    ).toBeTruthy();
  });

  it("edits and removes catalog entries", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
      "PATCH /v1/site/models/catalog/kimi": [200, { model: { ...KIMI, label: "Kimi" } }],
      "DELETE /v1/site/models/catalog/kimi": [204],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit kimi" }));
    const form = screen.getByRole("form", { name: "Edit kimi" });
    const label = within(form).getByLabelText("Shown as (optional)");
    await user.clear(label);
    await user.type(label, "Kimi");
    await user.click(within(form).getByRole("button", { name: "Save kimi" }));
    await screen.findByText(/Saved kimi/);
    expect(bodyOf(calls.find((c) => c.method === "PATCH"))).toEqual({ label: "Kimi" });
    await user.click(screen.getByRole("button", { name: "Remove kimi" }));
    await answerConfirm("Remove kimi from the catalog?", "Cancel");
    expect(summary(calls)).not.toContain("DELETE /v1/site/models/catalog/kimi");
    await user.click(screen.getByRole("button", { name: "Remove kimi" }));
    expect(await answerConfirm("Remove kimi from the catalog?", "Remove kimi")).toMatch(
      /Every team that enabled it loses it/,
    );
    await screen.findByText(/Removed kimi from the catalog/);
    expect(summary(calls)).toContain("DELETE /v1/site/models/catalog/kimi");
  });

  it("asks before removing a provider, and says when catalog models still use it", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await providersTab(user);
    const remove = await screen.findByRole("button", { name: "Remove Ollama Cloud" });
    await user.click(remove);
    expect(await answerConfirm("Ollama Cloud still serves 1 catalog model.", "Cancel")).toMatch(
      /server will refuse/,
    );
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(remove));
  });

  it("opens on the tab the address names; any other value is Models (KOBE-974)", async () => {
    stubApi({ "GET /v1/site/models": [200, MODELS] });
    window.history.replaceState(null, "", "/admin/site/models?tab=providers");
    renderSite(<SiteModelsPage />);
    expect(
      (await screen.findByRole("tab", { name: "Providers" })).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByRole("table", { name: /Providers/ })).toBeTruthy();
    cleanup();
    window.history.replaceState(null, "", "/admin/site/models?tab=nonsense");
    renderSite(<SiteModelsPage />);
    expect((await screen.findByRole("tab", { name: "Models" })).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("follows the address on Back (KOBE-974 review)", async () => {
    stubApi({ "GET /v1/site/models": [200, MODELS] });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await providersTab(user);
    window.history.replaceState(null, "", "/admin/site/models");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Models" }).getAttribute("aria-selected")).toBe(
        "true",
      ),
    );
    window.history.replaceState(null, "", "/admin/site/models?tab=providers");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(await screen.findByRole("table", { name: /Providers/ })).toBeTruthy();
  });

  it("an empty Models tab says to add a provider first, and its button goes to Providers", async () => {
    stubApi({ "GET /v1/site/models": [200, { ...MODELS, providers: [], catalog: [] }] });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    expect(await screen.findByText("Add a provider first.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a model" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    // The disabled + says why (its accessible description).
    const plus = screen.getByRole("button", { name: "Add a model" });
    expect(document.getElementById(must(plus.getAttribute("aria-describedby")))?.textContent).toBe(
      "Add a provider first",
    );
    await user.click(screen.getByRole("button", { name: "Go to Providers" }));
    expect(screen.getByRole("tab", { name: "Providers" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(window.location.search).toBe("?tab=providers");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Providers (0)" })),
    );
    expect(screen.getByText("No providers yet.")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Add a provider" })).toHaveLength(2);
  });

  it("shows an add error inside the panel and keeps it open (KOBE-997)", async () => {
    stubApi({
      "GET /v1/site/models": [200, { ...MODELS, providers: [], catalog: [] }],
      "POST /v1/site/models/providers": [409, { code: "conflict", message: "Already added." }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await openAddProvider(user);
    await user.selectOptions(within(form).getByLabelText("Kind"), "ollama");
    await user.type(within(form).getByLabelText("Base URL"), "https://ollama.com");
    await user.click(within(form).getByRole("button", { name: "Add provider" }));
    const dialog = screen.getByRole("dialog", { name: "Add a provider" });
    expect(await within(dialog).findByText("Already added.")).toBeTruthy();
    expect(screen.getAllByText("Already added.")).toHaveLength(1);
  });

  it("opens a provider's and a model's details from the name, with Edit (LP-5)", async () => {
    stubApi({
      "GET /v1/site/models": [200, MODELS],
      "GET /v1/site/models/providers/ollama/models": [200, LISTED],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "kimi" }));
    const model = within(await screen.findByRole("dialog", { name: "kimi" }));
    expect(model.getByText("ollama/kimi-k2.7-code")).toBeTruthy();
    await user.click(model.getByRole("button", { name: "Edit kimi" }));
    expect(await screen.findByRole("form", { name: "Edit kimi" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await providersTab(user);
    const name = screen.getByRole("button", { name: "Ollama Cloud" });
    await user.click(name);
    const provider = within(await screen.findByRole("dialog", { name: "Ollama Cloud" }));
    expect(provider.getByText("Set (revision 1)")).toBeTruthy();
    expect(provider.getByText("kimi")).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(name);
  });

  it("says so when the model gateway is not configured", async () => {
    stubApi({
      "GET /v1/site/models": [200, { ...MODELS, providers: [], catalog: [], configured: false }],
    });
    renderSite(<SiteModelsPage />);
    expect(await screen.findByText(/Model gateway: not configured/)).toBeTruthy();
    await providersTab(userEvent.setup());
    expect(screen.getByText(/providers can.t be added/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add a provider" })).toBeNull();
  });
});

describe("team: models", () => {
  const teamModel = (alias: string, enabled: boolean, is_default: boolean) => ({
    ...KIMI,
    alias,
    label: alias === "kimi" ? "Kimi K2.7 Code" : null,
    gateway_model: `ollama/${alias}`,
    enabled,
    is_default,
  });
  const TEAM_MODELS = {
    models: [
      teamModel("glm", true, false),
      teamModel("gpt", false, false),
      teamModel("kimi", true, true),
    ],
    default: "kimi",
  };

  it("enables, disables and picks the default, on the team's header", async () => {
    const calls = stubApi({
      "GET /v1/team/models": [200, TEAM_MODELS],
      "PUT /v1/team/models/gpt": [200, TEAM_MODELS],
      "PUT /v1/team/models/glm": [200, TEAM_MODELS],
    });
    renderTeam(<TeamModelsPage />);
    const user = userEvent.setup();
    expect(await screen.findByText("Kimi K2.7 Code", { selector: "strong" })).toBeTruthy();
    await user.click(screen.getByLabelText("gpt enabled"));
    await screen.findByText(/Enabled gpt/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/gpt")))).toEqual({ enabled: true });
    await user.click(screen.getByRole("button", { name: "Make default glm" }));
    await screen.findByText(/glm is the team's default model/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/glm")))).toEqual({
      enabled: true,
      is_default: true,
    });
    expect(calls.every((c) => c.headers.get("x-kaiju-team") === TEAM.id)).toBe(true);
    // A disabled model can't be the default.
    const gptRow = screen.getByRole("row", { name: /gpt/ });
    expect(within(gptRow).queryByRole("button", { name: /Make default/ })).toBeNull();
  });

  it("lowers a model's thinking maximum for the team, never above the site's (KOBE-260)", async () => {
    const site = {
      control: "reasoning_effort",
      allowed: true,
      default: "medium",
      max: "medium",
      lowest: "off",
    };
    const thinking = {
      ...teamModel("glm", true, false),
      thinking: site,
      thinking_max: null,
      thinking_in_team: { default: "medium", levels: ["off", "low", "medium"] },
    };
    const calls = stubApi({
      "GET /v1/team/models": [
        200,
        {
          models: [
            thinking,
            { ...thinking, alias: "gpt", gateway_model: "ollama/gpt", enabled: false },
            teamModel("kimi", true, true),
          ],
          default: "kimi",
        },
      ],
      "PUT /v1/team/models/glm": [200, TEAM_MODELS],
    });
    renderTeam(<TeamModelsPage />);
    const user = userEvent.setup();
    const select = await screen.findByLabelText("Highest thinking level for glm");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Site maximum (Medium)", "Off for the team", "Up to low"]);
    // Not enabled: nothing to narrow yet. No control: said so.
    expect(
      (screen.getByLabelText("Highest thinking level for gpt") as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(
      within(screen.getByRole("row", { name: /Kimi/ })).getByText("Not controlled"),
    ).toBeTruthy();
    await user.selectOptions(select, "low");
    await screen.findByText(/glm thinks at most at low/);
    expect(bodyOf(calls.find((c) => c.url.endsWith("/glm")))).toEqual({
      enabled: true,
      thinking_max: "low",
    });
  });

  it("warns before disabling the default, and when the team has none", async () => {
    const calls = stubApi({
      "GET /v1/team/models": [
        200,
        { models: [teamModel("kimi", true, true), teamModel("glm", true, false)], default: "kimi" },
      ],
    });
    renderTeam(<TeamModelsPage />);
    const user = userEvent.setup();
    const box = await screen.findByLabelText("Kimi K2.7 Code enabled");
    await user.click(box);
    const asked = await answerConfirm("Disable Kimi K2.7 Code?", "Cancel");
    expect(asked).toMatch(/team's default/);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect((box as HTMLInputElement).checked).toBe(true);
    cleanup();
    stubApi({
      "GET /v1/team/models": [200, { models: [teamModel("glm", true, false)], default: null }],
    });
    renderTeam(<TeamModelsPage />);
    await waitFor(() => expect(screen.getByText(/No default model/)).toBeTruthy());
  });
});
