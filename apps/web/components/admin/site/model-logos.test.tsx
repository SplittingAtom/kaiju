// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../lib/testing/must";
import { forbidNativeConfirm, renderSite, stubApi } from "../testing";
import { SiteModelsPage } from "./models-page";

/**
 * KOBE-892: Site console › Models shows each provider's and catalog model's logo and where it
 * comes from, and lets a site admin choose a bundled icon, upload a file or reset.
 */
const T = "2026-12-05T10:00:00Z";
const PROVIDER = {
  id: "lab",
  kind: "openai_compatible",
  name: "Lab",
  base_url: "http://lab:8000/v1",
  allow_private_network: true,
  key_set: false,
  key_revision: 0,
  gateway_provider: "lab",
  created_at: T,
  updated_at: T,
  logo: { source: "default" } as Record<string, string>,
};
const MODEL = {
  alias: "sonnet",
  provider_id: "lab",
  model: "claude-sonnet-4-5",
  label: "Sonnet",
  gateway_model: "lab/claude-sonnet-4-5",
  input_modalities: ["text"],
  max_output_tokens: null,
  context_window: null,
  reasoning: false,
  created_at: T,
  updated_at: T,
  logo: { source: "matched", icon: "claude" },
};
const MODELS = (provider = PROVIDER, model = MODEL) => ({
  providers: [provider],
  catalog: [model],
  gateway: {
    desired_version: 1,
    synced_version: 1,
    in_sync: true,
    last_synced_at: T,
    last_attempt_at: T,
    last_error: null,
  },
  configured: true,
});

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const catalogRow = async () =>
  within(await screen.findByRole("table", { name: /Catalog models/ })).getByRole("row", {
    name: /sonnet/,
  });

describe("site console: model and provider logos", () => {
  it("shows each logo with its source", async () => {
    stubApi({ "GET /v1/site/models": [200, MODELS()] });
    renderSite(<SiteModelsPage />);
    const row = await catalogRow();
    expect(row.textContent).toContain("Automatic: Claude");
    expect(row.querySelector("img")?.getAttribute("src")).toBe("/model-logos/claude.svg");
    await userEvent.setup().click(screen.getByRole("tab", { name: "Providers" }));
    const providers = await screen.findByRole("table", { name: /Providers/ });
    const lab = within(providers).getByRole("row", { name: /Lab/ });
    expect(lab.textContent).toContain("Default (no match)");
    expect(lab.querySelector('[data-model-logo="default"]')).not.toBeNull();
  });

  it("chooses a bundled icon for a provider, then resets it", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [
        [200, MODELS()],
        [200, MODELS({ ...PROVIDER, logo: { source: "chosen", icon: "nvidia" } })],
        [200, MODELS()],
      ],
      "PUT /v1/site/models/logos/provider/lab": [
        200,
        { logo: { source: "chosen", icon: "nvidia" } },
      ],
      "DELETE /v1/site/models/logos/provider/lab": [200, { logo: { source: "default" } }],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("tab", { name: "Providers" }));
    await user.click(await screen.findByRole("button", { name: "Logo of Lab" }));
    const editor = must(
      document.querySelector<HTMLElement>('[data-model-logo-editor="provider:lab"]'),
    );
    expect(within(editor).getByRole("button", { name: "Reset to automatic" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.selectOptions(
      within(editor).getByRole("combobox", { name: "Bundled icon" }),
      "nvidia",
    );
    await user.click(within(editor).getByRole("button", { name: "Use this icon" }));
    expect(await screen.findByText("Lab now shows the chosen icon.")).toBeTruthy();
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ icon: "nvidia" });
    await waitFor(() => expect(document.body.textContent).toContain("Logo of Lab: Chosen: NVIDIA"));
    const reset = within(
      must(document.querySelector<HTMLElement>('[data-model-logo-editor="provider:lab"]')),
    ).getByRole("button", { name: "Reset to automatic" });
    await waitFor(() => expect(reset).toHaveProperty("disabled", false));
    await user.click(reset);
    expect(await screen.findByText("Lab is back to its automatic logo.")).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("uploads a file for a model, and shows the server's refusal of an unsafe SVG", async () => {
    const calls = stubApi({
      "GET /v1/site/models": [200, MODELS()],
      "PUT /v1/site/models/logos/model/sonnet/file": [
        [422, { code: "svg_refused", message: "This SVG is refused: it has a <script> element." }],
        [200, { logo: { source: "uploaded", url: "/v1/model-logos/model/sonnet?v=1" } }],
      ],
    });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Logo of sonnet" }));
    const input = screen.getByLabelText("Upload a logo") as HTMLInputElement;
    expect(input.getAttribute("accept")).toContain("image/svg+xml");
    await user.upload(
      input,
      new File(["<svg><script/></svg>"], "bad.svg", { type: "image/svg+xml" }),
    );
    expect(await screen.findByText(/it has a <script> element/)).toBeTruthy();
    await user.upload(input, new File([new Uint8Array(8)], "ok.png", { type: "image/png" }));
    expect(await screen.findByText("Uploaded a logo for Sonnet.")).toBeTruthy();
    const uploads = calls.filter((c) => c.method === "PUT");
    expect(uploads).toHaveLength(2);
    expect(uploads[0]?.body).toBeInstanceOf(FormData);
  });

  it("refuses a file over 256 KiB in the browser, before sending it", async () => {
    const calls = stubApi({ "GET /v1/site/models": [200, MODELS()] });
    renderSite(<SiteModelsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Logo of sonnet" }));
    const input = screen.getByLabelText("Upload a logo") as HTMLInputElement;
    await user.upload(
      input,
      new File([new Uint8Array(256 * 1024 + 1)], "big.png", { type: "image/png" }),
    );
    expect(await screen.findByText("This file is over 256 KiB.")).toBeTruthy();
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });
});
