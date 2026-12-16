// @vitest-environment happy-dom
import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsoleOverview } from "./overview";
import { durationText, formatTokens, formatUsd, rateText, SummaryTiles } from "./summary-tiles";
import { TeamAuditPage } from "./team/audit-page";
import { forbidNativeConfirm, renderSite, renderTeam, stubApi } from "./testing";

// KOBE-852 (AO-3): health and usage tiles on the Workspace and Site console homes.

const TEAM_URL = "GET /v1/team/summary";
const SITE_URL = "GET /v1/site/summary";
const WINDOWS = { day: "2026-11-27T12:00:00.000Z", week: "2026-11-21T12:00:00.000Z" };
const w = <T,>(day: T, week: T) => ({ day, week });

const teamBody = {
  windows: WINDOWS,
  generatedAt: "2026-11-28T12:00:00.000Z",
  tiles: [
    {
      kind: "runs",
      href: "/admin/team/usage",
      data: w(
        { runs: 3, conversations: 2, failedRuns: 1 },
        { runs: 25, conversations: 9, failedRuns: 3 },
      ),
    },
    {
      kind: "failures",
      href: "/admin/team/audit?category=run",
      data: w(
        { runs: 3, conversations: 2, failedRuns: 1, toolCalls: 10, failedToolCalls: 1 },
        { runs: 25, conversations: 9, failedRuns: 3, toolCalls: 80, failedToolCalls: 4 },
      ),
    },
    {
      kind: "usage",
      href: "/admin/team/usage",
      data: {
        ...w(
          { calls: 3, tokens: 1200, costUsd: 1 },
          { calls: 40, tokens: 2_500_000, costUsd: 12.5 },
        ),
        budget: { monthlyUsd: 50, monthlyTokens: null, monthUsd: 20, monthTokens: 0 },
      },
    },
    { kind: "approvals", href: "/admin/team/audit?category=approval", error: true },
    {
      kind: "provider_errors",
      href: "/admin/team/usage",
      data: {
        ...w({ calls: 3, errors: 1 }, { calls: 40, errors: 2 }),
        providers: [{ provider: "anthropic", day: 1, week: 2 }],
      },
    },
    {
      kind: "top_skills",
      href: "/admin/team/skills",
      data: { skills: [{ name: "xlsx", source: "team", day: 1, week: 7 }] },
    },
    { kind: "something_newer", href: null, data: {} },
  ],
};

const siteBody = {
  windows: WINDOWS,
  generatedAt: "2026-11-28T12:00:00.000Z",
  tiles: [
    {
      kind: "workspaces",
      href: "/admin/site/usage",
      data: {
        bySpend: [
          {
            teamId: "t-m",
            name: "Marketing",
            runs: 6,
            failedRuns: 3,
            failureRate: 0.5,
            costUsd: 7,
          },
        ],
        byFailureRate: [
          {
            teamId: "t-m",
            name: "Marketing",
            runs: 6,
            failedRuns: 3,
            failureRate: 0.5,
            costUsd: 7,
          },
        ],
      },
    },
    {
      kind: "system_health",
      href: null,
      data: {
        status: "red",
        checks: [
          { id: "nodes", title: "Nodes", status: "green", label: "3 of 3 nodes ready" },
          {
            id: "team_reconcile",
            title: "Workspace namespaces",
            status: "red",
            label: "1 of 4 namespaces failed to reconcile",
          },
          {
            id: "deployments",
            title: "Kaiju services",
            status: "unknown",
            label: "Not visible to Kaiju",
          },
        ],
      },
    },
  ],
};

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("formatting", () => {
  it("writes rates, tokens, dollars and durations in words a screen reader reads", () => {
    expect(rateText(1, 8)).toBe("13% (1 of 8)");
    expect(rateText(0, 0)).toBe("none");
    expect(rateText(null, null)).toBe("—");
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(25_400)).toBe("25k");
    expect(formatTokens(2_500_000)).toBe("2.5M");
    expect(formatUsd(0.004)).toBe("<$0.01");
    expect(formatUsd(12.5)).toBe("$12.50");
    expect(durationText(45)).toBe("45 s");
    expect(durationText(150)).toBe("3 min");
    expect(durationText(null)).toBe("—");
  });
});

describe("Workspace home tiles", () => {
  it("shows each tile with its 24 h and 7 d figures and a Details link; a failed tile says so", async () => {
    stubApi({ [TEAM_URL]: [200, teamBody] });
    renderTeam(<ConsoleOverview kind="team" />, {
      permissions: ["team.members.manage", "team.audit.read", "team.budgets.manage"],
    });
    const area = await screen.findByRole("region", { name: "Health and usage" });
    const cards = await within(area).findAllByRole("listitem", { name: /./ });
    // Unknown kinds (a newer server) are skipped.
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Conversations and runs",
      "Failures",
      "Tokens and spend",
      "Approvals: couldn't load",
      "Model provider errors",
      "Most used skills",
    ]);
    const failures = within(area).getByRole("listitem", { name: "Failures" });
    expect(failures.textContent).toMatch(/24 h/);
    expect(failures.textContent).toMatch(/7 d/);
    expect(failures.textContent).toMatch(/Failed tool calls10% \(1 of 10\)5% \(4 of 80\)/);
    expect(
      within(failures)
        .getByRole("link", { name: /Details/ })
        .getAttribute("href"),
    ).toBe("/admin/team/audit?category=run");
    const usage = within(area).getByRole("listitem", { name: "Tokens and spend" });
    expect(usage.textContent).toMatch(/2\.5M/);
    expect(usage.textContent).toMatch(/This month: \$20\.00 of \$50\.00 budget \(40%\)/);
    expect(within(usage).getByRole("link", { name: "Budgets" }).getAttribute("href")).toBe(
      "/admin/team/budgets",
    );
    const approvals = within(area).getByRole("listitem", { name: /Approvals/ });
    expect(approvals.textContent).toMatch(/Couldn't load this tile/);
    expect(within(area).getByRole("listitem", { name: "Most used skills" }).textContent).toMatch(
      /xlsx17/,
    );
  });

  it("asks nothing for a member who may open no tile", async () => {
    const calls = stubApi({});
    renderTeam(<SummaryTiles kind="team" />, { role: "member", permissions: ["team.chat"] });
    expect(screen.queryByRole("region", { name: "Health and usage" })).toBeNull();
    expect(calls.filter((c) => c.url.includes("/summary"))).toEqual([]);
  });

  it("stops refreshing while the tab is hidden", async () => {
    vi.useFakeTimers();
    const calls = stubApi({ [TEAM_URL]: [200, teamBody] });
    renderTeam(<SummaryTiles kind="team" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const count = () => calls.filter((c) => c.url === "/v1/team/summary").length;
    expect(count()).toBe(1);
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(180_000);
    });
    expect(count()).toBe(1);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(count()).toBe(2);
  });
});

describe("Site home tiles", () => {
  it("ranks Workspaces with links and summarises system health with text labels", async () => {
    stubApi({ [SITE_URL]: [200, siteBody] });
    renderSite(<SummaryTiles kind="site" />);
    const area = await screen.findByRole("region", { name: "Health and usage" });
    const ws = await within(area).findByRole("listitem", { name: "Top Workspaces (7 days)" });
    const links = within(ws).getAllByRole("link", { name: "Marketing" });
    expect(links[0]?.getAttribute("href")).toBe("/admin/site/teams#team-t-m");
    expect(ws.textContent).toMatch(/50% \(3 of 6\)/);
    const health = within(area).getByRole("listitem", { name: "System health" });
    expect(health.textContent).toMatch(/Overall: Problem/);
    expect(health.textContent).toMatch(/OKNodes: 3 of 3 nodes ready/);
    expect(health.textContent).toMatch(/ProblemWorkspace namespaces: 1 of 4 namespaces failed/);
    expect(health.textContent).toMatch(/UnknownKaiju services: Not visible to Kaiju/);
    // No System health page yet (KOBE-637): no Details link on that tile.
    expect(within(health).queryByRole("link", { name: /Details/ })).toBeNull();
  });

  it("is not shown to a Skill reviewer", () => {
    const calls = stubApi({});
    renderSite(<SummaryTiles kind="site" />, "user", ["skill_reviewer"]);
    expect(screen.queryByRole("region", { name: "Health and usage" })).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("Team audit view filtered from a tile", () => {
  it("asks for the category in the link and says the view is filtered", async () => {
    window.history.pushState({}, "", "/admin/team/audit?category=approval");
    const calls = stubApi({
      "GET /v1/team/audit?limit=50&category=approval": [
        200,
        { events: [], nextCursor: null, renamedToolSegments: {} },
      ],
      "GET /v1/team/break-glass": [200, { active: [], history: [] }],
    });
    renderTeam(<TeamAuditPage />);
    // KOBE-972: the filter is a removable chip of the shared viewer.
    expect(
      await screen.findByRole("button", { name: "Remove filter Category: approval" }),
    ).toBeTruthy();
    expect(calls.some((c) => c.url === "/v1/team/audit?limit=50&category=approval")).toBe(true);
    window.history.pushState({}, "", "/");
  });
});
