// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../../lib/testing/axe";
import { must } from "../../../lib/testing/must";
import { renderSite, stubApi } from "../testing";
import { SettingsPage } from "./settings-page";

/**
 * KOBE-1172 (AU-E, decision AU-3): System settings' **Agent question wait**, how long an agent's
 * questions wait for the member: 1 to 60 minutes, 30 by default; the server audits a change.
 */
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Settings: Agent question wait", () => {
  it("shows the wait, refuses values out of range and saves a change", async () => {
    const calls = stubApi({
      "GET /v1/site/settings": [
        [200, { requireTwoFactor: false, agentQuestionWaitMinutes: 30 }],
        [200, { requireTwoFactor: false, agentQuestionWaitMinutes: 45 }],
      ],
      "PUT /v1/site/settings": [200, { requireTwoFactor: false, agentQuestionWaitMinutes: 45 }],
    });
    const { container } = renderSite(<SettingsPage />, "admin");
    const form = within(await screen.findByRole("form", { name: "Agent question wait" }));
    const field = form.getByLabelText("Agent question wait (minutes)") as HTMLInputElement;
    expect(field.value).toBe("30");
    expect(form.getByText(/1 to 60; the default is 30/)).toBeTruthy();
    const save = form.getByRole("button", { name: "Save question wait" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await expectNoAxeViolations(container);
    for (const bad of ["0", "61", "1.5"]) {
      await userEvent.clear(field);
      await userEvent.type(field, bad);
      expect(save.disabled).toBe(true);
      expect(form.getByText("A whole number from 1 to 60.")).toBeTruthy();
    }
    await userEvent.clear(field);
    await userEvent.type(field, "45");
    await userEvent.click(save);
    await screen.findByText("Agent questions now wait 45 minutes for an answer.");
    const put = must(calls.find((c) => c.method === "PUT"));
    expect(JSON.parse(String(put.body))).toEqual({ agentQuestionWaitMinutes: 45 });
  });

  it("is not shown by a server that has no such setting", async () => {
    stubApi({ "GET /v1/site/settings": [200, { requireTwoFactor: false }] });
    renderSite(<SettingsPage />, "admin");
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("form", { name: "Agent question wait" })).toBeNull();
  });
});
