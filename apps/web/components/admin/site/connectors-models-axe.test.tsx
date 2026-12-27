// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSite, stubApi } from "../testing";
import { ConnectorsPage } from "./connectors-page";
import { SiteModelsPage } from "./models-page";

/** KOBE-997 (LP-A): the Site connector registry and Models and providers pass axe. */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function noAxeViolations(container: HTMLElement) {
  const result = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    // No layout in the test DOM: contrast is checked by the theme tests and the browser spec.
    rules: { "color-contrast": { enabled: false } },
  });
  expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const T = "2026-10-05T10:00:00.000Z";
const CONNECTOR = {
  id: "c-1",
  name: "catalyst",
  url: "https://catalyst.example/mcp",
  iconUrl: null,
  authKind: "api_key",
  status: "active",
  toolCount: 3,
  driftedCount: 1,
  templatesCount: 1,
  templatesDriftedCount: 0,
  credentialSource: "site",
  siteKeyHint: null,
  siteKeyStale: false,
  refreshSkipped: null,
  refreshedAt: null,
  createdAt: T,
  updatedAt: T,
};

const MODELS = {
  providers: [
    {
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
    },
  ],
  catalog: [
    {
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
    },
  ],
  gateway: {
    desired_version: 4,
    synced_version: 4,
    in_sync: true,
    last_synced_at: T,
    last_attempt_at: T,
    last_error: null,
  },
  configured: true,
};

describe("axe (WCAG 2.1 A and AA)", () => {
  it("the connector registry list and its register panel", async () => {
    stubApi({ "GET /v1/site/connectors": [200, { connectors: [CONNECTOR] }] });
    const { container } = renderSite(<ConnectorsPage />);
    await screen.findByRole("switch", { name: "catalyst active" });
    await noAxeViolations(container);
    await userEvent.click(screen.getByRole("button", { name: "Register a connector" }));
    await noAxeViolations(await screen.findByRole("dialog", { name: "Register a connector" }));
  });

  it("the Models and Providers tabs", async () => {
    stubApi({ "GET /v1/site/models": [200, MODELS] });
    const { container } = renderSite(<SiteModelsPage />);
    await screen.findByRole("table", { name: /Catalog models/ });
    await noAxeViolations(container);
    await userEvent.click(screen.getByRole("tab", { name: "Providers" }));
    await screen.findByRole("table", { name: /Providers/ });
    await noAxeViolations(container);
  });
});
