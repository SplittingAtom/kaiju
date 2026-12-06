// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { must } from "../../lib/testing/must";
import { renderTeam, stubApi } from "../admin/testing";
import { MySettingsPage } from "./my-settings-page";

afterEach(cleanup);

const BASE = "/v1/team/smart-starters";

describe("My settings › Smart Starters opt-out (KOBE-896 ac-2)", () => {
  it("counts by default; a member keeps their conversations out from the next refresh", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [200, { enabled: true, site_allowed: true, active: true }],
      [`GET ${BASE}/opt-out`]: [
        [200, { opted_out: false }],
        [200, { opted_out: true }],
      ],
      [`PUT ${BASE}/opt-out`]: [200, { opted_out: true }],
    });
    renderTeam(<MySettingsPage />, { role: "member", permissions: [] });
    const box = (await screen.findByRole("checkbox", {
      name: /Use my conversations for Smart Starters/,
    })) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.getByText(/Smart Starters are on in this workspace/)).toBeTruthy();
    expect(screen.getByText(/takes effect at the next refresh/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "How Smart Starters work" }).getAttribute("href")).toBe(
      "/docs/chat/smart-starters",
    );
    await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/no longer count toward Smart Starters, from the next refresh/);
    expect(JSON.parse(String(must(calls.find((c) => c.method === "PUT")).body))).toEqual({
      opted_out: true,
    });
  });

  it("says when the workspace has Smart Starters off", async () => {
    stubApi({
      [`GET ${BASE}`]: [200, { enabled: false, site_allowed: true, active: false }],
      [`GET ${BASE}/opt-out`]: [200, { opted_out: true }],
    });
    renderTeam(<MySettingsPage />, { role: "member", permissions: [] });
    const box = (await screen.findByRole("checkbox", {
      name: /Use my conversations for Smart Starters/,
    })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/Smart Starters are off in this workspace/)).toBeTruthy();
  });
});
