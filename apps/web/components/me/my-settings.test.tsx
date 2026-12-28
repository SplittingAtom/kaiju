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

describe("My settings › Suggestions for attachments (KOBE-1002 ac-6)", () => {
  const CS = "/v1/team/context-starters/hide";
  const SMART = {
    [`GET ${BASE}`]: [200, { enabled: true, site_allowed: true, active: true }],
    [`GET ${BASE}/opt-out`]: [200, { opted_out: false }],
  } as const;

  it("shows them again after the member hid them", async () => {
    const calls = stubApi({
      ...SMART,
      [`GET ${CS}`]: [
        [200, { hidden: true, active: true }],
        [200, { hidden: false, active: true }],
      ],
      [`PUT ${CS}`]: [200, { hidden: false, active: true }],
    });
    renderTeam(<MySettingsPage />, { role: "member", permissions: [] });
    const box = (await screen.findByRole("checkbox", {
      name: /Show suggestions for my attachments/,
    })) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByText(/Suggestions for attachments are on in this workspace/)).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "How suggestions for attachments work" })
        .getAttribute("href"),
    ).toBe("/docs/chat/smart-starters#suggestions-for-your-attachments");
    await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: "Save suggestions for attachments" }));
    await screen.findByText(/shown again in this workspace/);
    expect(
      JSON.parse(String(must(calls.find((c) => c.url === CS && c.method === "PUT")).body)),
    ).toEqual({ hidden: false });
  });

  it("says when the workspace has them off", async () => {
    stubApi({ ...SMART, [`GET ${CS}`]: [200, { hidden: false, active: false }] });
    renderTeam(<MySettingsPage />, { role: "member", permissions: [] });
    await screen.findByRole("checkbox", { name: /Show suggestions for my attachments/ });
    expect(screen.getByText(/Suggestions for attachments are off in this workspace/)).toBeTruthy();
  });
});

describe("My settings › Roster emails (KOBE-1146)", () => {
  const SMART = {
    [`GET ${BASE}`]: [200, { enabled: true, site_allowed: true, active: true }],
    [`GET ${BASE}/opt-out`]: [200, { opted_out: false }],
  } as const;

  it("is on by default; turning it off stores roster_emails false", async () => {
    const calls = stubApi({
      ...SMART,
      "GET /v1/me/preferences": [
        [200, { preferences: {} }],
        [200, { preferences: { roster_emails: false } }],
      ],
      "PUT /v1/me/preferences": [200, { preferences: { roster_emails: false } }],
    });
    renderTeam(<MySettingsPage />, { role: "member", permissions: [] });
    const box = (await screen.findByRole("checkbox", {
      name: /Email me about agent roster proposals and decisions/,
    })) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.getByText(/notices in the bell stay/)).toBeTruthy();
    await userEvent.click(box);
    await userEvent.click(screen.getByRole("button", { name: "Save roster emails" }));
    await screen.findByText(/no longer get roster emails/);
    const put = must(calls.find((c) => c.method === "PUT" && c.url === "/v1/me/preferences"));
    expect(JSON.parse(String(put.body))).toEqual({ roster_emails: false });
  });

  it("shows it off when the member turned it off", async () => {
    stubApi({
      ...SMART,
      "GET /v1/me/preferences": [200, { preferences: { roster_emails: false } }],
    });
    renderTeam(<MySettingsPage />, { role: "member", permissions: [] });
    const box = (await screen.findByRole("checkbox", {
      name: /Email me about agent roster proposals and decisions/,
    })) as HTMLInputElement;
    expect(box.checked).toBe(false);
  });
});
