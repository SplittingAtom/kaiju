// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentSuggestionSetting } from "./agent-suggestion-setting";

/**
 * KOBE-1036 (Agent builder 5.13): My memory's **Suggest agents from my memory** switch reads the
 * member's setting and saves a change at once; it turns suggestions back on after Don't suggest
 * again.
 */
const TEAM = "00000000-0000-4000-8000-0000000000t1";

function fakeApi(enabled: boolean, saveOk = true) {
  return {
    setting: vi.fn(() => Promise.resolve({ ok: true as const, status: 200, data: { enabled } })),
    setSetting: vi.fn((next: boolean) =>
      Promise.resolve(
        saveOk
          ? { ok: true as const, status: 200, data: { enabled: next } }
          : {
              ok: false as const,
              error: { status: 500, code: "internal", message: "nope" },
            },
      ),
    ),
  };
}

afterEach(cleanup);

describe("AgentSuggestionSetting", () => {
  it("turns suggestions back on after Don't suggest again, axe clean", async () => {
    const api = fakeApi(false);
    render(<AgentSuggestionSetting teamId={TEAM} api={api} />);
    const sw = await screen.findByRole("switch", { name: "Suggest agents from my memory" });
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("false"));
    await waitFor(() => expect(sw.hasAttribute("disabled")).toBe(false));
    expect(screen.getByRole("heading", { name: "Settings" })).toBeTruthy();
    const found = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(found.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    await userEvent.click(sw);
    expect(api.setSetting).toHaveBeenCalledWith(true);
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
  });

  it("says so when a change can't be saved", async () => {
    const api = fakeApi(true, false);
    render(<AgentSuggestionSetting teamId={TEAM} api={api} />);
    const sw = await screen.findByRole("switch", { name: "Suggest agents from my memory" });
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
    await userEvent.click(sw);
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn't save. Try again.");
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });
});
