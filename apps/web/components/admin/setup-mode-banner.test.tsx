// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubApi } from "./testing";
import { SetupModeBanner } from "./setup-mode-banner";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Setup mode banner", () => {
  it("says Setup mode is on, until when, and links to Settings", async () => {
    stubApi({
      "GET /v1/site/skills/quick-setup/status": [200, { on: true, until: "2026-12-19T10:00:00Z" }],
    });
    render(<SetupModeBanner hidden={false} />);
    expect(await screen.findByText("Setup mode is on")).toBeDefined();
    expect(screen.getByRole("link", { name: "Open Settings" }).getAttribute("href")).toBe(
      "/admin/site/settings",
    );
  });

  it("shows nothing while it is off, or when the status can't be read", async () => {
    const calls = stubApi({
      "GET /v1/site/skills/quick-setup/status": [200, { on: false, until: null }],
    });
    const { container } = render(<SetupModeBanner hidden={false} />);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(container.textContent).toBe("");
    cleanup();
    stubApi({});
    const again = render(<SetupModeBanner hidden={false} />);
    await new Promise((r) => setTimeout(r, 10));
    expect(again.container.textContent).toBe("");
  });
});
