// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { must } from "../../lib/testing/must";
import { TeamSmartStartersPage } from "./team/smart-starters-page";
import { answerConfirm, forbidNativeConfirm, renderTeam, stubApi } from "./testing";

beforeEach(forbidNativeConfirm);
afterEach(cleanup);

const BASE = "/v1/team/smart-starters";

function preview(over: Record<string, unknown> = {}) {
  return {
    settings: { enabled: true, site_allowed: true, active: true },
    last_refresh: null,
    starters: [
      {
        id: "a-1",
        origin: "admin",
        label: "Plan the sprint",
        prompt: "Plan the sprint",
        member_count: null,
        pinned: true,
        hidden: false,
        generated_at: null,
        created_at: "2026-12-01T10:00:00.000Z",
      },
      {
        id: "g-1",
        origin: "generated",
        label: "Summarise last week's sales",
        prompt: "Summarise last week's sales by region",
        member_count: 5,
        pinned: false,
        hidden: false,
        generated_at: "2026-12-04T02:00:00.000Z",
        created_at: "2026-12-01T10:00:00.000Z",
      },
      {
        id: "g-2",
        origin: "generated",
        label: "Draft a status note",
        prompt: "Draft a status note",
        member_count: 3,
        pinned: false,
        hidden: true,
        generated_at: "2026-12-04T02:00:00.000Z",
        created_at: "2026-12-01T10:00:00.000Z",
      },
    ],
    resources: [
      {
        id: "r-1",
        kind: "project_file",
        name: "Q4 plan",
        detail: "notes/budget.md",
        use_count: 9,
        member_count: 4,
        last_used_at: "2026-12-04T09:00:00.000Z",
      },
    ],
    ...over,
  };
}

describe("Team console › Smart Starters (KOBE-896 ac-1)", () => {
  it("shows the switch, the guide link, the preview and the resources", async () => {
    stubApi({ [`GET ${BASE}/preview`]: [200, preview()] });
    renderTeam(<TeamSmartStartersPage />);
    const toggle = await screen.findByRole("checkbox", {
      name: /Show Smart Starters in new conversations/,
    });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/sends a few conversation titles to the provider/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "How Smart Starters work" }).getAttribute("href")).toBe(
      "/docs/chat/smart-starters",
    );
    expect(screen.getByText("Not refreshed yet.")).toBeTruthy();
    const suggestions = screen.getByRole("table", { name: "Suggestions" });
    expect(within(suggestions).getByText("Summarise last week's sales")).toBeTruthy();
    expect(within(suggestions).getByText("Hidden")).toBeTruthy();
    expect(
      within(suggestions).getByRole("button", { name: "Show Draft a status note" }),
    ).toBeTruthy();
    const resources = screen.getByRole("table", { name: "Popular resources" });
    expect(within(resources).getByText("Q4 plan")).toBeTruthy();
    expect(within(resources).getByText("notes/budget.md")).toBeTruthy();
    expect(screen.getByText("Plan the sprint")).toBeTruthy();
  });

  it("is disabled with an explanation while the site does not allow Smart Starters", async () => {
    stubApi({
      [`GET ${BASE}/preview`]: [
        200,
        preview({ settings: { enabled: false, site_allowed: false, active: false } }),
      ],
    });
    renderTeam(<TeamSmartStartersPage />);
    const toggle = await screen.findByRole("checkbox", {
      name: /Show Smart Starters in new conversations/,
    });
    expect((toggle as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/This site does not allow Smart Starters/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Refresh now" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("turns Smart Starters on", async () => {
    const calls = stubApi({
      [`GET ${BASE}/preview`]: [
        200,
        preview({ settings: { enabled: false, site_allowed: true, active: false } }),
      ],
      [`PUT ${BASE}`]: [200, { enabled: true, site_allowed: true, active: true }],
    });
    renderTeam(<TeamSmartStartersPage />);
    await userEvent.click(
      await screen.findByRole("checkbox", { name: /Show Smart Starters in new conversations/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/Smart Starters are on for this workspace/);
    expect(JSON.parse(String(must(calls.find((c) => c.method === "PUT")).body))).toEqual({
      enabled: true,
    });
  });

  it("refreshes now and shows the outcome and the last refresh", async () => {
    stubApi({
      [`GET ${BASE}/preview`]: [
        [200, preview()],
        [
          200,
          preview({
            last_refresh: {
              trigger: "on_demand",
              started_at: "2026-12-05T10:00:00.000Z",
              finished_at: "2026-12-05T10:00:05.000Z",
              ok: true,
              starters: 2,
              resources: 1,
            },
          }),
        ],
      ],
      [`POST ${BASE}/refresh`]: [
        200,
        { topics: 2, starters: 2, dropped: 1, hidden: 0, removed: 0, resources: 1 },
      ],
    });
    renderTeam(<TeamSmartStartersPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Refresh now" }));
    await screen.findByText(/Refreshed: 2 suggestions \(1 dropped by the privacy check\)/);
    await screen.findByText(
      (_, el) =>
        el?.tagName === "P" &&
        /^Last refreshed .+ \(Refresh now\): 2 suggestions, 1 popular resources\.$/.test(
          el.textContent ?? "",
        ),
    );
  });

  it("shows why a refresh failed", async () => {
    stubApi({
      [`GET ${BASE}/preview`]: [
        200,
        preview({
          last_refresh: {
            trigger: "nightly",
            started_at: "2026-12-05T02:00:00.000Z",
            finished_at: "2026-12-05T02:00:01.000Z",
            ok: false,
            reason: "budget",
          },
        }),
      ],
      [`POST ${BASE}/refresh`]: [
        429,
        { code: "refresh_busy", message: "A refresh started less than 5 minutes ago." },
      ],
    });
    renderTeam(<TeamSmartStartersPage />);
    expect(await screen.findByText(/budget was at 80 % or more/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Refresh now" }));
    await screen.findByText(/A refresh started less than 5 minutes ago/);
  });

  it("never shows a generated suggestion as Pinned, even when its row is pinned (KOBE-1149)", async () => {
    const base = preview();
    const starters = base.starters.map((s) => (s.id === "g-1" ? { ...s, pinned: true } : s));
    stubApi({ [`GET ${BASE}/preview`]: [200, { ...base, starters }] });
    renderTeam(<TeamSmartStartersPage />);
    const suggestions = await screen.findByRole("table", { name: "Suggestions" });
    const row = must(within(suggestions).getByText("Summarise last week's sales").closest("tr"));
    expect(within(row).queryByText("Pinned")).toBeNull();
    expect(within(row).getByText("Shown")).toBeTruthy();
  });

  it("hides a suggestion", async () => {
    const calls = stubApi({
      [`GET ${BASE}/preview`]: [200, preview()],
      [`PUT ${BASE}/starters/g-1/hidden`]: [200, { ...preview().starters[1], hidden: true }],
    });
    renderTeam(<TeamSmartStartersPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Hide Summarise last week's sales" }),
    );
    await screen.findByText(/is hidden. It stays hidden while members keep asking about it/);
    expect(JSON.parse(String(must(calls.find((c) => c.url.endsWith("/hidden"))).body))).toEqual({
      hidden: true,
    });
  });

  it("pins a starter of the admin's own wording and deletes one after asking", async () => {
    const calls = stubApi({
      [`GET ${BASE}/preview`]: [200, preview()],
      [`POST ${BASE}/starters`]: [
        201,
        { ...preview().starters[0], id: "a-2", label: "Review the roadmap" },
      ],
      [`DELETE ${BASE}/starters/a-1`]: [200, preview().starters[0]],
    });
    renderTeam(<TeamSmartStartersPage />);
    expect(await screen.findByRole("heading", { name: "Your pinned starters (1)" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Suggestions (2)" })).toBeTruthy();
    // List first (KOBE-998): the + opens the form in a side panel.
    const add = screen.getByRole("button", { name: "Pin a starter" });
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", { name: "Pin a starter" });
    const pin = within(panel).getByRole("button", { name: "Pin starter" });
    expect((pin as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(
      within(panel).getByRole("textbox", { name: /Chip text/ }),
      "Review the roadmap",
    );
    await userEvent.click(pin);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(add);
    await screen.findByText(/"Review the roadmap" is pinned first/);
    expect(JSON.parse(String(must(calls.find((c) => c.method === "POST")).body))).toEqual({
      label: "Review the roadmap",
    });

    const remove = screen.getByRole("button", { name: "Delete Plan the sprint" });
    expect(remove.dataset["variant"]).toBe("danger");
    await userEvent.click(remove);
    await answerConfirm(/Delete "Plan the sprint"/, "Delete");
    await screen.findByText(/"Plan the sprint" is deleted/);
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });
});

describe("Team console › Smart Starters › pinned starters list (KOBE-998)", () => {
  it("offers a labelled button when none is pinned, and no + once four are", async () => {
    stubApi({ [`GET ${BASE}/preview`]: [200, preview({ starters: [] })] });
    renderTeam(<TeamSmartStartersPage />);
    await screen.findByText("No pinned starters yet.");
    expect(screen.getAllByRole("button", { name: "Pin a starter" })).toHaveLength(2);
    cleanup();
    const own = (id: string) => ({ ...preview().starters[0], id, label: `Starter ${id}` });
    stubApi({
      [`GET ${BASE}/preview`]: [200, preview({ starters: ["1", "2", "3", "4"].map(own) })],
    });
    renderTeam(<TeamSmartStartersPage />);
    const add = await screen.findByRole("button", { name: "Pin a starter" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(add);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/has 4 pinned starters: delete one to add another/)).toBeTruthy();
  });
});

describe("Team console › Smart Starters › Suggestions for attachments (KOBE-1002 ac-6)", () => {
  const CS = "/v1/team/context-starters";

  it("is on by default and an admin turns it off", async () => {
    const calls = stubApi({
      [`GET ${BASE}/preview`]: [200, preview()],
      [`GET ${CS}`]: [
        [200, { enabled: true, site_allowed: true, active: true }],
        [200, { enabled: false, site_allowed: true, active: false }],
      ],
      [`PUT ${CS}`]: [200, { enabled: false, site_allowed: true, active: false }],
    });
    renderTeam(<TeamSmartStartersPage />);
    const section = within(
      await screen.findByRole("region", { name: "Suggestions for attachments" }),
    );
    const toggle = (await section.findByRole("checkbox", {
      name: /Suggest starters for attachments in new conversations/,
    })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(section.getByText(/charged to the member's own budget/)).toBeTruthy();
    expect(
      section
        .getByRole("link", { name: "How suggestions for attachments work" })
        .getAttribute("href"),
    ).toBe("/docs/chat/smart-starters#suggestions-for-your-attachments");
    await userEvent.click(toggle);
    await userEvent.click(
      section.getByRole("button", { name: "Save suggestions for attachments" }),
    );
    await screen.findByText(/Suggestions for attachments are off for this workspace/);
    const put = must(calls.find((c) => c.method === "PUT" && c.url === CS));
    expect(JSON.parse(String(put.body))).toEqual({ enabled: false });
  });

  it("cannot be turned on while the site does not allow it", async () => {
    stubApi({
      [`GET ${BASE}/preview`]: [200, preview()],
      [`GET ${CS}`]: [200, { enabled: false, site_allowed: false, active: false }],
    });
    renderTeam(<TeamSmartStartersPage />);
    const section = within(
      await screen.findByRole("region", { name: "Suggestions for attachments" }),
    );
    const toggle = (await section.findByRole("checkbox", {
      name: /Suggest starters for attachments/,
    })) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(section.getByText(/This site does not allow suggestions for attachments/)).toBeTruthy();
  });
});
