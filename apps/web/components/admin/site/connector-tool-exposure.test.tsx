// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connector } from "../../../lib/admin/api/site/connectors";
import { ToolExposureSection } from "./connector-tool-exposure";

/** KOBE-1067: how a connector's tools reach the agent (Automatic, Direct, Deferred). */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ID = "11111111-1111-4111-8111-111111111111";
const connector = (over: Partial<Connector> = {}) =>
  ({ id: ID, toolCount: 30, ...over }) as unknown as Connector;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("ToolExposureSection", () => {
  it("is Automatic by default and says what that means for this connector", () => {
    render(<ToolExposureSection connector={connector()} />);
    expect((screen.getByRole("radio", { name: "Automatic" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(
      screen.getByText(/With all 30 pinned tools offered, Automatic is deferred/),
    ).toBeTruthy();
    cleanup();
    render(<ToolExposureSection connector={connector({ toolCount: 15 })} />);
    expect(screen.getByText(/With all 15 pinned tools offered, Automatic is direct/)).toBeTruthy();
  });

  it("saves a choice with a PUT", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(json({ tool_exposure: "direct" }));
    render(<ToolExposureSection connector={connector({ toolExposure: "deferred" })} />);
    expect((screen.getByRole("radio", { name: "Deferred" }) as HTMLInputElement).checked).toBe(
      true,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Direct" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved."));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/v1/site/connectors/${ID}/tool-exposure`);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ tool_exposure: "direct" });
    expect((screen.getByRole("radio", { name: "Direct" }) as HTMLInputElement).checked).toBe(true);
  });

  it("says why a change was not saved and keeps the choice", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      json({ code: "not_found", message: "No such connector." }, 404),
    );
    render(<ToolExposureSection connector={connector()} />);
    await userEvent.click(screen.getByRole("radio", { name: "Deferred" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Not saved/));
    expect((screen.getByRole("radio", { name: "Automatic" }) as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("has no axe violations", async () => {
    render(<ToolExposureSection connector={connector()} />);
    const found = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
