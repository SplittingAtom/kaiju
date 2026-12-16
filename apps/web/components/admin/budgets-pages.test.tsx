// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../lib/testing/must";
import type { BudgetStatusLine } from "../../lib/admin/api/budgets";
import { budgetBannerText } from "../chat/run-notices";
import { SiteBudget } from "./site/site-budget";
import {
  BUDGET_LEVEL_CLASS,
  TeamBudgetsPage,
  budgetLevel,
  percentOf,
  spentOf,
  tokensOf,
} from "./team/budgets-page";
import {
  forbidNativeConfirm,
  TEAM,
  answerConfirm,
  renderSite,
  renderTeam,
  stubApi,
  summary,
} from "./testing";

const spend = (month: number, day: number, monthTokens = 0, dayTokens = 0) => ({
  month_usd: month,
  day_usd: day,
  month_tokens: monthTokens,
  day_tokens: dayTokens,
});
const none = { monthly_usd: null, daily_usd: null, monthly_tokens: null, daily_tokens: null };
const BUDGETS = {
  period: { month: "2026-10-01", day: "2026-10-04" },
  site: {
    user_requests_per_minute: 60,
    percent_used: { month_usd: 12, day_usd: null, month_tokens: null, day_tokens: null },
  },
  team: {
    ...none,
    monthly_usd: 100,
    monthly_tokens: 1_000_000,
    user_requests_per_minute: null,
    spent: spend(42, 2, 250_000, 10_000),
    member_default: none,
  },
  effective_requests_per_minute: 60,
  members: [
    {
      ...none,
      user_id: "u-bob",
      name: "Bob",
      email: "b@x.io",
      monthly_usd: 10,
      spent: spend(9, 1),
    },
  ],
};
const MEMBERS = {
  members: [
    { userId: "u-bob", name: "Bob", email: "b@x.io", role: "member", joinedAt: "2026-10-01" },
    { userId: "u-cy", name: "Cy", email: "c@x.io", role: "member", joinedAt: "2026-10-01" },
  ],
};

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const body = (calls: ReturnType<typeof stubApi>, method: string, url?: string) =>
  JSON.parse(
    String(must(calls.find((c) => c.method === method && (!url || c.url === url))).body),
  ) as unknown;

describe("budget usage colours (KOBE-301)", () => {
  it("turn amber at 80 % and red at 100 %, with an icon and words, never colour alone", async () => {
    stubApi({
      "GET /v1/team/budgets": [
        200,
        {
          ...BUDGETS,
          team: { ...BUDGETS.team, spent: spend(85, 2, 1_000_000, 10_000) },
        },
      ],
      "GET /v1/team/members": [200, MEMBERS],
    });
    renderTeam(<TeamBudgetsPage />);
    const warn = (await screen.findByText(/\$85\.00 of \$100\.00 \(85 %\)/)).closest(
      "[data-budget-level]",
    );
    expect(warn?.getAttribute("data-budget-level")).toBe("warn");
    expect(warn?.className).toBe("text-status-attention");
    expect(warn?.querySelector("svg[aria-hidden]")).not.toBeNull();
    const full = must(screen.getAllByText(/1M of 1M tokens \(100 %\)/)[0]).closest(
      "[data-budget-level]",
    );
    expect(full?.getAttribute("data-budget-level")).toBe("full");
    expect(full?.className).toBe("font-semibold text-status-failed");
    expect(full?.textContent).toContain("used up");
    // Below 80 %: plain.
    expect(
      screen
        .getByText(/\$2\.00 \(no budget\)/)
        .closest("[data-budget-level]")
        ?.getAttribute("data-budget-level"),
    ).toBe("ok");
  });

  it("reads the status colours", () => {
    expect(budgetLevel(null)).toBe("ok");
    expect(budgetLevel(79)).toBe("ok");
    expect(budgetLevel(80)).toBe("warn");
    expect(budgetLevel(100)).toBe("full");
    // Decided on the exact share, not the rounded text ("80 %", "100 %").
    expect(budgetLevel(percentOf(79.6, 100))).toBe("ok");
    expect(budgetLevel(percentOf(99.6, 100))).toBe("warn");
    expect(budgetLevel(percentOf(1, 0))).toBe("full");
    // The status colours' utilities (app/tailwind.css maps them to --kaiju-status-*).
    expect(BUDGET_LEVEL_CLASS.warn).toBe("text-status-attention");
    expect(BUDGET_LEVEL_CLASS.full).toMatch(/\btext-status-failed\b/);
    expect(BUDGET_LEVEL_CLASS.ok).toBeUndefined();
  });
});

describe("team budgets page (KOBE-42)", () => {
  it("shows dollar and token spend and saves the team's budgets and rate", async () => {
    const calls = stubApi({
      "GET /v1/team/budgets": [200, BUDGETS],
      "GET /v1/team/members": [200, MEMBERS],
      "PUT /v1/team/budgets/team": [200, BUDGETS],
    });
    renderTeam(<TeamBudgetsPage />);
    expect(await screen.findByText(/\$42\.00 of \$100\.00 \(42 %\)/)).toBeTruthy();
    expect(screen.getAllByText(/250k of 1M tokens \(25 %\)/).length).toBeGreaterThan(0);
    // The site budget in percent only.
    expect(screen.getByText("12 % used").parentElement?.textContent).toMatch(/Dollars: 12 % used/);
    await userEvent.type(screen.getByLabelText("Team Daily ($)"), "5.5");
    await userEvent.type(screen.getByLabelText("Team Daily (tokens)"), "200,000");
    await userEvent.type(screen.getByLabelText("Requests per minute (max 60)"), "20");
    await userEvent.click(screen.getByRole("button", { name: "Save team budget" }));
    await screen.findByText("The team budget was saved.");
    expect(body(calls, "PUT")).toEqual({
      monthly_usd: 100,
      daily_usd: 5.5,
      monthly_tokens: 1_000_000,
      daily_tokens: 200_000,
      user_requests_per_minute: 20,
    });
    expect(must(calls.find((c) => c.method === "PUT")).headers.get("x-kaiju-team")).toBe(TEAM.id);
  });

  it("saves the default member budget", async () => {
    const calls = stubApi({
      "GET /v1/team/budgets": [200, BUDGETS],
      "GET /v1/team/members": [200, MEMBERS],
      "PUT /v1/team/budgets/team": [200, BUDGETS],
    });
    renderTeam(<TeamBudgetsPage />);
    await userEvent.type(await screen.findByLabelText("Default Daily (tokens)"), "50000");
    await userEvent.click(screen.getByRole("button", { name: "Save default member budget" }));
    await screen.findByText("The default member budget was saved.");
    expect(body(calls, "PUT")).toEqual({
      member_default: { ...none, daily_tokens: 50_000 },
    });
  });

  it("refuses a rate above the site's and amounts that are not numbers", async () => {
    const calls = stubApi({
      "GET /v1/team/budgets": [200, BUDGETS],
      "GET /v1/team/members": [200, MEMBERS],
    });
    renderTeam(<TeamBudgetsPage />);
    await userEvent.type(await screen.findByLabelText("Requests per minute (max 60)"), "61");
    await userEvent.click(screen.getByRole("button", { name: "Save team budget" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/1 to 60/);
    await userEvent.type(screen.getByLabelText("Team Monthly (tokens)"), "x");
    await userEvent.click(screen.getByRole("button", { name: "Save team budget" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/whole numbers of tokens/);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("lists member budgets first and sets one in the side panel (KOBE-998)", async () => {
    const calls = stubApi({
      "GET /v1/team/budgets": [200, BUDGETS],
      "GET /v1/team/members": [200, MEMBERS],
      "PUT /v1/team/budgets/members/u-cy": [200, BUDGETS],
    });
    renderTeam(<TeamBudgetsPage />);
    expect(await screen.findByRole("heading", { name: "Member budgets (1)" })).toBeTruthy();
    const add = screen.getByRole("button", { name: "Set a member budget" });
    await userEvent.click(add);
    const panel = await screen.findByRole("dialog", { name: "Set a member budget" });
    // Only members without a budget of their own are offered; Bob's is edited from his row.
    expect(
      within(panel)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Choose…", "Cy"]);
    await userEvent.click(within(panel).getByRole("button", { name: "Save member budget" }));
    expect((await within(panel).findByRole("alert")).textContent).toMatch(/Choose a member/);
    await userEvent.selectOptions(within(panel).getByLabelText("Member"), "u-cy");
    await userEvent.type(within(panel).getByLabelText("Member Monthly ($)"), "25");
    await userEvent.click(within(panel).getByRole("button", { name: "Save member budget" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await screen.findByText("The member's budget was saved.");
    expect(body(calls, "PUT")).toEqual({ ...none, monthly_usd: 25 });
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Set a member budget");
  });

  it("edits a member's budget from its row, starting from their amounts", async () => {
    const calls = stubApi({
      "GET /v1/team/budgets": [200, BUDGETS],
      "GET /v1/team/members": [200, MEMBERS],
      "PUT /v1/team/budgets/members/u-bob": [200, BUDGETS],
    });
    renderTeam(<TeamBudgetsPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Edit the budget of Bob" }));
    const panel = await screen.findByRole("dialog", { name: "Budget of Bob" });
    expect(within(panel).queryByLabelText("Member")).toBeNull();
    const monthly = within(panel).getByLabelText("Member Monthly ($)") as HTMLInputElement;
    expect(monthly.value).toBe("10");
    await userEvent.clear(monthly);
    await userEvent.type(monthly, "12");
    await userEvent.click(within(panel).getByRole("button", { name: "Save member budget" }));
    await screen.findByText("The member's budget was saved.");
    expect(body(calls, "PUT")).toEqual({ ...none, monthly_usd: 12 });
  });

  it("removes a member's budget after asking, from a red icon", async () => {
    const calls = stubApi({
      "GET /v1/team/budgets": [200, BUDGETS],
      "GET /v1/team/members": [200, MEMBERS],
      "DELETE /v1/team/budgets/members/u-bob": [200, BUDGETS],
    });
    renderTeam(<TeamBudgetsPage />);
    const remove = await screen.findByRole("button", { name: "Remove the budget of Bob" });
    expect(remove.dataset["variant"]).toBe("danger");
    await userEvent.click(remove);
    expect(summary(calls)).not.toContain("DELETE /v1/team/budgets/members/u-bob");
    await answerConfirm("Remove Bob's budget?", "Remove budget");
    await screen.findByText("Removed Bob's budget.");
    expect(summary(calls)).toContain("DELETE /v1/team/budgets/members/u-bob");
  });

  it("offers a labelled button when no member has a budget", async () => {
    stubApi({
      "GET /v1/team/budgets": [200, { ...BUDGETS, members: [] }],
      "GET /v1/team/members": [200, MEMBERS],
    });
    renderTeam(<TeamBudgetsPage />);
    await screen.findByText("No member has a budget of their own.");
    expect(screen.getAllByRole("button", { name: "Set a member budget" })).toHaveLength(2);
  });

  it("formats spend with or without a budget", () => {
    expect(spentOf(3, null)).toBe("$3.00 (no budget)");
    expect(spentOf(1, 0)).toBe("$1.00 of $0.00 (100 %)");
    expect(tokensOf(1500, null)).toBe("1.5k tokens (no budget)");
  });
});

describe("site budget (KOBE-42)", () => {
  it("saves the site's dollar and token budgets and per-user rate", async () => {
    const limits = { ...none, user_requests_per_minute: 60, updated_at: "2026-10-01T00:00:00Z" };
    const calls = stubApi({
      "GET /v1/site/budget": [200, limits],
      "PUT /v1/site/budget": [200, { ...limits, monthly_usd: 500 }],
    });
    renderSite(<SiteBudget />);
    await userEvent.type(await screen.findByLabelText("Site Monthly ($)"), "500");
    await userEvent.type(screen.getByLabelText("Site Monthly (tokens)"), "9000000");
    await userEvent.click(screen.getByRole("button", { name: "Save site budget" }));
    await screen.findByText("Site budget saved.");
    expect(body(calls, "PUT")).toEqual({
      ...none,
      monthly_usd: 500,
      monthly_tokens: 9_000_000,
      user_requests_per_minute: 60,
    });
  });
});

describe("chat budget banner text", () => {
  const line = (
    over: Partial<BudgetStatusLine> & Pick<BudgetStatusLine, "scope" | "percent" | "state">,
  ): BudgetStatusLine => ({
    period: "month",
    unit: "usd",
    limit: 10,
    spent: 1,
    ...over,
  });

  it("names the most used budget and its unit; nothing below 80 %", () => {
    expect(
      budgetBannerText({ state: "ok", lines: [line({ scope: "team", percent: 10, state: "ok" })] }),
    ).toBeNull();
    expect(
      budgetBannerText({
        state: "warning",
        lines: [
          line({ scope: "team", percent: 85, state: "warning" }),
          line({ scope: "user", percent: 10, state: "ok" }),
        ],
      }),
    ).toBe("Your team's monthly model budget is 85 % used.");
    expect(
      budgetBannerText({
        state: "exhausted",
        lines: [
          line({ scope: "user", unit: "tokens", period: "day", percent: 100, state: "exhausted" }),
        ],
      }),
    ).toMatch(/^Your daily token budget is used up: new messages can't start a run/);
    expect(
      budgetBannerText({
        state: "warning",
        lines: [line({ scope: "site", percent: 90, state: "warning" })],
      }),
    ).toBe("The site's monthly model budget is 90 % used.");
  });
});

describe("team eval cap (KOBE-327, KOBE-328)", () => {
  const WITH_CAP = {
    ...BUDGETS,
    spent_by_kind: [
      { kind: "run", usd: 40, tokens: 200_000 },
      { kind: "eval", usd: 1.5, tokens: 40_000 },
      { kind: "eval_judge", usd: 0.5, tokens: 10_000 },
    ],
    eval_cap: { usd: 5, tokens: null, month_usd: 2, month_tokens: 50_000 },
  };
  const ADMIN = { permissions: ["team.skills.review", "team.budgets.manage"] };

  it("shows spend by kind and edits the cap in dollars or tokens, or removes it", async () => {
    const calls = stubApi({
      "GET /v1/team/budgets": [200, WITH_CAP],
      "GET /v1/team/members": [200, MEMBERS],
      "PUT /v1/team/budgets/eval-cap": [200, {}],
    });
    renderTeam(<TeamBudgetsPage />, ADMIN);
    expect(await screen.findByRole("rowheader", { name: "Skill evals" })).toBeTruthy();
    expect(screen.getByRole("rowheader", { name: "Eval judge" })).toBeTruthy();
    expect(screen.getByText(/Team eval cap: \$2\.00 of \$5\.00 \(40 %\)/)).toBeTruthy();
    const amount = screen.getByLabelText("Cap per month");
    expect((amount as HTMLInputElement).value).toBe("5");
    // A sub-cent cap is refused here, before the server sees it.
    await userEvent.clear(amount);
    await userEvent.type(amount, "0.001");
    await userEvent.click(screen.getByRole("button", { name: "Save eval cap" }));
    expect(screen.getByRole("alert").textContent).toMatch(/at least \$0\.01, in whole cents/);
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    await userEvent.clear(amount);
    await userEvent.type(amount, "2000000");
    await userEvent.selectOptions(screen.getByLabelText("In"), "Tokens");
    await userEvent.click(screen.getByRole("button", { name: "Save eval cap" }));
    await screen.findByText("The team eval cap was saved.");
    expect(body(calls, "PUT")).toEqual({ evalCap: { tokens: 2_000_000 } });
    await userEvent.click(await screen.findByRole("button", { name: "Remove cap" }));
    await screen.findByText("The team eval cap was removed.");
    expect(JSON.parse(String(calls.filter((c) => c.method === "PUT").at(-1)?.body))).toEqual({
      evalCap: null,
    });
  });

  it("is not offered to a skills reviewer without the budget permission", async () => {
    stubApi({
      "GET /v1/team/budgets": [200, WITH_CAP],
      "GET /v1/team/members": [200, MEMBERS],
    });
    renderTeam(<TeamBudgetsPage />, { permissions: ["team.skills.review"] });
    await screen.findByRole("rowheader", { name: "Skill evals" });
    expect(screen.queryByRole("form", { name: "Team eval cap" })).toBeNull();
  });
});
