// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import axe from "axe-core";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsoleOverview } from "./overview";
import { durationText, formatTokens, formatUsd, rateText, SummaryTiles } from "./summary-tiles";
import { TeamAuditPage } from "./team/audit-page";
import { forbidNativeConfirm, renderSite, renderTeam, stubApi } from "./testing";
import { summaryQuery } from "../../lib/admin/api/summary";
import {
  LayoutPreferencesContext,
  type LayoutPreferences,
  type LayoutPreferencesApi,
} from "../../lib/shell/preferences";

// KOBE-852 (AO-3): health and usage tiles on the Workspace and Site console homes.

const TEAM_URL = `GET /v1/team/summary${summaryQuery(7)}`;
const TEAM_URL_30 = `GET /v1/team/summary${summaryQuery(30)}`;
const SITE_URL = `GET /v1/site/summary${summaryQuery(7)}`;
const DAYS = ["09", "10", "11", "12", "13", "14", "15"].map((d) => `2026-12-${d}`);
/** KOBE-978: a tile's daily series. */
const trend = (values: number[], previous: number) => ({
  points: values.map((value, i) => ({ day: DAYS[i] ?? `2026-11-${10 + i}`, value })),
  previous,
});
const WINDOWS = { day: "2026-11-27T12:00:00.000Z", week: "2026-11-21T12:00:00.000Z" };
const w = <T,>(day: T, week: T) => ({ day, week });

const teamBody = {
  windows: WINDOWS,
  generatedAt: "2026-11-28T12:00:00.000Z",
  tiles: [
    {
      kind: "runs",
      href: "/admin/team/usage",
      data: {
        ...w(
          { runs: 3, conversations: 2, failedRuns: 1 },
          { runs: 25, conversations: 9, failedRuns: 3 },
        ),
        trend: trend([12, 9, 15, 20, 18, 22, 25], 87),
      },
    },
    {
      kind: "failures",
      href: "/admin/team/audit?category=run",
      data: {
        ...w(
          { runs: 3, conversations: 2, failedRuns: 1, toolCalls: 10, failedToolCalls: 1 },
          { runs: 25, conversations: 9, failedRuns: 3, toolCalls: 80, failedToolCalls: 4 },
        ),
        trend: trend([0, 0, 1, 0, 1, 0, 1], 6),
      },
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
        trend: trend([1, 2, 1.5, 2, 2, 2, 2], 12.5),
      },
    },
    { kind: "approvals", href: "/admin/team/audit?category=approval", error: true },
    {
      kind: "provider_errors",
      href: "/admin/team/usage",
      data: {
        ...w({ calls: 3, errors: 1 }, { calls: 40, errors: 2 }),
        providers: [{ provider: "anthropic", day: 1, week: 2 }],
        trend: trend([0, 0, 0, 0, 0, 1, 1], 0),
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
    const count = () => calls.filter((c) => c.url.startsWith("/v1/team/summary")).length;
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

/** The shell's layout preferences, with the saves recorded. */
function withPreferences(ui: ReactElement, stored: LayoutPreferences | null = {}) {
  const saved: LayoutPreferences[] = [];
  const api: LayoutPreferencesApi = { preferences: stored, save: (c) => saved.push(c) };
  return {
    ui: <LayoutPreferencesContext.Provider value={api}>{ui}</LayoutPreferencesContext.Provider>,
    saved,
  };
}

describe("Trends in the tiles (KOBE-978)", () => {
  it("leads each numeric tile with its range total, change and sparkline", async () => {
    stubApi({ [TEAM_URL]: [200, teamBody] });
    renderTeam(<SummaryTiles kind="team" />, {
      permissions: ["team.members.manage", "team.audit.read", "team.budgets.manage"],
    });
    const area = await screen.findByRole("region", { name: "Health and usage" });
    const runs = await within(area).findByRole("listitem", { name: "Conversations and runs" });
    const head = within(runs).getByTestId("trend-headline");
    expect(head.textContent).toMatch(/^121runs over 7 calendar days/);
    // Runs are neutral: up 39% in muted text, the words for screen readers.
    const runsChange = within(runs).getByTestId("trend-change");
    expect(runsChange.dataset.tone).toBe("neutral");
    expect(runsChange.textContent).toBe("▲ 39%up 39% on the previous 7 days");
    expect(
      within(runs).getByText(
        "7-day trend: 12, 9, 15, 20, 18, 22, 25 runs; up 39% on the previous 7 days.",
      ),
    ).toBeTruthy();
    // Fewer failures is good; provider errors after none before read "new" (bad).
    const failures = within(area).getByRole("listitem", { name: "Failures" });
    expect(within(failures).getByTestId("trend-change").dataset.tone).toBe("good");
    expect(within(failures).getByTestId("trend-change").textContent).toMatch(/^▼ 50%down 50%/);
    const errors = within(area).getByRole("listitem", { name: "Model provider errors" });
    expect(within(errors).getByTestId("trend-change").textContent).toBe(
      "newnew: none in the previous 7 days",
    );
    expect(within(errors).getByTestId("trend-change").dataset.tone).toBe("bad");
    const usage = within(area).getByRole("listitem", { name: "Tokens and spend" });
    expect(within(usage).getByTestId("trend-headline").textContent).toMatch(
      /^\$12\.50spent over 7 calendar days0%/,
    );
    // Per-day values on focus.
    const line = within(runs).getByRole("group", { name: "Runs by day" });
    fireEvent.focus(line);
    expect(screen.getByRole("tooltip").textContent).toBe("Tue, Dec 15: 25 runs");
    // A failed tile and a tile without a number have no trend.
    expect(within(area).getByRole("listitem", { name: /Approvals/ }).textContent).not.toMatch(
      /calendar days/,
    );
    expect(
      within(within(area).getByRole("listitem", { name: "Most used skills" })).queryByTestId(
        "trend-headline",
      ),
    ).toBeNull();
  });

  it("switches every sparkline to 30 days at once and remembers the choice", async () => {
    const calls = stubApi({
      [TEAM_URL]: [200, teamBody],
      [TEAM_URL_30]: [200, { ...teamBody, range: { days: 30, timeZone: "UTC" } }],
    });
    const { ui, saved } = withPreferences(<SummaryTiles kind="team" />);
    renderTeam(ui);
    const area = await screen.findByRole("region", { name: "Health and usage" });
    await within(area).findByRole("listitem", { name: "Conversations and runs" });
    const range = within(area).getByRole("group", { name: "Trend range" });
    const seven = within(range).getByRole("button", { name: "7d" });
    const thirty = within(range).getByRole("button", { name: "30d" });
    expect(seven.getAttribute("aria-pressed")).toBe("true");
    expect(thirty.getAttribute("aria-pressed")).toBe("false");
    await act(async () => {
      fireEvent.click(thirty);
    });
    expect(thirty.getAttribute("aria-pressed")).toBe("true");
    expect(saved).toEqual([{ consoleTrendDays: 30 }]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toContain(TEAM_URL_30);
  });

  it("says it is loading while a new range is on its way, then clears (KOBE-1009)", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    stubApi({
      [TEAM_URL]: [200, teamBody],
      [TEAM_URL_30]: [200, { ...teamBody, range: { days: 30, timeZone: "UTC" } }],
    });
    // The 30-day answer waits for the gate.
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === TEAM_URL_30.slice(4)) await gate;
      return answer(url, init);
    });
    renderTeam(<SummaryTiles kind="team" />);
    const area = await screen.findByRole("region", { name: "Health and usage" });
    await within(area).findByRole("listitem", { name: "Conversations and runs" });
    expect(within(area).getByRole("status").textContent).toBe("");
    await act(async () => {
      fireEvent.click(within(area).getByRole("button", { name: "30d" }));
    });
    expect(within(area).getByRole("status").textContent).toBe("Loading 30 days…");
    expect(
      within(area)
        .getByRole("listitem", { name: "Conversations and runs" })
        .parentElement?.getAttribute("aria-busy"),
    ).toBe("true");
    await act(async () => {
      release();
    });
    await vi.waitFor(() => expect(within(area).getByRole("status").textContent).toBe(""));
    expect(
      within(area)
        .getByRole("listitem", { name: "Conversations and runs" })
        .parentElement?.getAttribute("aria-busy"),
    ).toBe("false");
  });

  it("says the days are UTC days when the server fell back to UTC (KOBE-1009)", async () => {
    stubApi({
      [TEAM_URL]: [
        200,
        { ...teamBody, range: { days: 7, timeZone: "UTC", timeZoneFallback: true } },
      ],
    });
    renderTeam(<SummaryTiles kind="team" />);
    const area = await screen.findByRole("region", { name: "Health and usage" });
    expect((await within(area).findByTestId("trend-utc-note")).textContent).toMatch(/UTC days/);
  });

  it("does not mention UTC when the server used the browser's zone", async () => {
    stubApi({ [TEAM_URL]: [200, { ...teamBody, range: { days: 7, timeZone: "Europe/London" } }] });
    renderTeam(<SummaryTiles kind="team" />);
    const area = await screen.findByRole("region", { name: "Health and usage" });
    await within(area).findByRole("listitem", { name: "Conversations and runs" });
    expect(within(area).queryByTestId("trend-utc-note")).toBeNull();
  });

  it("starts on the admin's stored range", async () => {
    const calls = stubApi({ [TEAM_URL_30]: [200, teamBody] });
    const { ui } = withPreferences(<SummaryTiles kind="team" />, { consoleTrendDays: 30 });
    renderTeam(ui);
    const area = await screen.findByRole("region", { name: "Health and usage" });
    await within(area).findByRole("listitem", { name: "Conversations and runs" });
    expect(within(area).getByRole("button", { name: "30d" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([TEAM_URL_30]);
  });

  it("waits for the stored range before asking", async () => {
    const calls = stubApi({ [TEAM_URL]: [200, teamBody] });
    const { ui } = withPreferences(<SummaryTiles kind="team" />, null);
    renderTeam(ui);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("region", { name: "Health and usage" }).textContent).toMatch(/Loading/);
    expect(calls).toEqual([]);
  });

  it("still shows the figures from a server without series", async () => {
    const { trend: _t, ...runsData } = teamBody.tiles[0]?.data as Record<string, unknown>;
    stubApi({
      [TEAM_URL]: [200, { ...teamBody, tiles: [{ ...teamBody.tiles[0], data: runsData }] }],
    });
    renderTeam(<SummaryTiles kind="team" />);
    const runs = await screen.findByRole("listitem", { name: "Conversations and runs" });
    expect(within(runs).queryByTestId("trend-headline")).toBeNull();
    expect(runs.textContent).toMatch(/Runs325/);
  });

  it("has no axe violations (WCAG 2.1 A and AA)", async () => {
    stubApi({ [TEAM_URL]: [200, teamBody] });
    const { container } = renderTeam(<SummaryTiles kind="team" />, {
      permissions: ["team.members.manage", "team.audit.read", "team.budgets.manage"],
    });
    await screen.findByRole("listitem", { name: "Conversations and runs" });
    fireEvent.focus(screen.getByRole("group", { name: "Runs by day" }));
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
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
