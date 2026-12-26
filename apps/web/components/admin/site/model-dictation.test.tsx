// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forbidNativeConfirm, renderSite, stubApi } from "../testing";
import { SiteModelsPage } from "./models-page";

/**
 * KOBE-1070: Site console › Models: catalog models used for dictation (transcription, priced per
 * minute of audio, marked and kept out of Workspaces) and the Site setting Dictation.
 */
const T = "2026-12-24T10:00:00Z";
const PROVIDER = {
  id: "openai",
  kind: "openai",
  name: "OpenAI",
  base_url: null,
  allow_private_network: false,
  key_set: true,
  key_revision: 1,
  gateway_provider: "openai",
  created_at: T,
  updated_at: T,
};
const MODEL = {
  provider_id: "openai",
  input_modalities: ["text"],
  max_output_tokens: null,
  context_window: null,
  reasoning: false,
  input_usd_per_mtok: null,
  output_usd_per_mtok: null,
  cache_read_usd_per_mtok: null,
  cache_write_usd_per_mtok: null,
  long_prompt: null,
  created_at: T,
  updated_at: T,
};
const CHAT = {
  ...MODEL,
  alias: "gpt",
  label: null,
  model: "gpt-x",
  gateway_model: "openai/gpt-x",
  capability: "chat",
  usd_per_audio_minute: null,
};
const WHISPER = {
  ...MODEL,
  alias: "whisper",
  label: "Whisper",
  model: "whisper-1",
  gateway_model: "openai/whisper-1",
  capability: "transcription",
  usd_per_audio_minute: 0.006,
};
const MODELS = {
  providers: [PROVIDER],
  catalog: [CHAT, WHISPER],
  gateway: {
    desired_version: 1,
    synced_version: 1,
    in_sync: true,
    last_synced_at: T,
    last_attempt_at: T,
    last_error: null,
  },
  configured: true,
};
const SETTINGS = {
  requireTwoFactor: false,
  dictationProvider: "browser",
  dictationModelAlias: null,
};

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const bodyOf = (calls: ReturnType<typeof stubApi>, method: string, path: string) =>
  JSON.parse(
    String(calls.find((c) => c.method === method && c.url.endsWith(path))?.body ?? "null"),
  ) as Record<string, unknown> | null;

describe("site console: dictation models and setting", () => {
  it("marks a transcription model and shows its per-minute price", async () => {
    stubApi({ "GET /v1/site/models": [200, MODELS], "GET /v1/site/settings": [200, SETTINGS] });
    renderSite(<SiteModelsPage />);
    const table = await screen.findByRole("table", { name: /Catalog models/ });
    const whisper = within(table).getByRole("row", { name: /whisper/ });
    expect(whisper.textContent).toContain("Dictation");
    expect(whisper.textContent).toContain("$0.006 per audio minute");
    expect(within(table).getByRole("row", { name: /gpt/ }).textContent).not.toContain("Dictation");
  });

  it("adds a dictation model with its capability and per-minute price", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS],
      "GET /v1/site/settings": [200, SETTINGS],
      "POST /v1/site/models/catalog": [201, { model: WHISPER }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add a model" }));
    const form = await screen.findByRole("form", { name: "Add a catalog model" });
    await user.type(within(form).getByLabelText("Alias"), "whisper");
    await user.selectOptions(within(form).getByLabelText("Used for"), "transcription");
    await user.type(within(form).getByLabelText("Model"), "whisper-1");
    expect(within(form).queryByLabelText("Accepts images (vision).")).toBeNull();
    await user.type(within(form).getByLabelText(/Price per minute of audio/), "0.006");
    await user.click(within(form).getByRole("button", { name: "Add to catalog" }));
    await waitFor(() => expect(bodyOf(calls, "POST", "/catalog")).not.toBeNull());
    expect(bodyOf(calls, "POST", "/catalog")).toEqual({
      alias: "whisper",
      provider_id: "openai",
      model: "whisper-1",
      capability: "transcription",
      usd_per_audio_minute: 0.006,
    });
  });

  it("saves the Site setting: Site model with its transcription model", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS],
      "GET /v1/site/settings": [200, SETTINGS],
      "PUT /v1/site/settings": [
        200,
        { ...SETTINGS, dictationProvider: "site_model", dictationModelAlias: "whisper" },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await screen.findByRole("form", { name: "Dictation" });
    const select = within(form).getByLabelText("Transcription model");
    // Only transcription models are offered.
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["None", "Whisper"]);
    await user.click(within(form).getByLabelText("Site model"));
    await user.selectOptions(select, "whisper");
    const save = within(form).getByRole("button", { name: "Save dictation" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    await user.click(save);
    await waitFor(() => expect(bodyOf(calls, "PUT", "/v1/site/settings")).not.toBeNull());
    expect(bodyOf(calls, "PUT", "/v1/site/settings")).toEqual({
      dictationProvider: "site_model",
      dictationModelAlias: "whisper",
    });
    expect((await within(form).findByRole("status")).textContent).toBe(
      "Dictation now uses whisper.",
    );
  });

  it("shows the server's refusal", async () => {
    stubApi({
      "GET /v1/site/models": [200, MODELS],
      "GET /v1/site/settings": [200, SETTINGS],
      "PUT /v1/site/settings": [
        400,
        {
          code: "model_required",
          message: "Choose the transcription model before turning on Site model dictation.",
        },
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    const form = await screen.findByRole("form", { name: "Dictation" });
    await user.click(within(form).getByLabelText("Site model"));
    const save = within(form).getByRole("button", { name: "Save dictation" });
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    await user.click(save);
    expect(
      await within(form).findByText(
        "Choose the transcription model before turning on Site model dictation.",
      ),
    ).toBeTruthy();
  });
});
