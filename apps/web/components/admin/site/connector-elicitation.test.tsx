// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connector } from "../../../lib/admin/api/site/connectors";
import { ElicitationSection } from "./connector-elicitation";

/** KOBE-986 (EL-2): the Site switch that lets a connector ask members for input. */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const CONNECTOR = {
  id: "11111111-1111-4111-8111-111111111111",
  elicitationEnabled: true,
} as unknown as Connector;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("ElicitationSection", () => {
  it("is on by default and turns off with a PUT", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ enabled: false }));
    render(<ElicitationSection connector={{ id: CONNECTOR.id } as unknown as Connector} />);
    const toggle = screen.getByRole("switch", { name: "Let this connector ask members for input" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Saved."));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`/v1/site/connectors/${CONNECTOR.id}/elicitation`);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(init.body as string)).toEqual({ enabled: false });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/Kaiju does not let the connector's server ask members/)).toBeTruthy();
  });

  it("says why a change was not saved", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      json({ code: "not_found", message: "No such connector." }, 404),
    );
    render(<ElicitationSection connector={CONNECTOR} />);
    await userEvent.click(screen.getByRole("switch"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/Not saved/));
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
  });

  it("has no axe violations", async () => {
    render(<ElicitationSection connector={CONNECTOR} />);
    const found = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
