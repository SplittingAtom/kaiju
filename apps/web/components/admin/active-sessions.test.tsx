// @vitest-environment happy-dom
import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActiveSessions } from "./active-sessions";
import { ConsoleOverview } from "./overview";
import { forbidNativeConfirm, renderSite, renderTeam, stubApi } from "./testing";

// KOBE-851: active sessions with CPU and memory on the Workspace and Site console homes.

const GiB = 2 ** 30;
const TEAM_URL = "GET /v1/team/sessions";
const SITE_URL = "GET /v1/site/sessions";

const teamBody = (over: Record<string, unknown> = {}) => ({
  metrics: { available: true },
  sandboxLimit: { cpuCores: 2, memoryBytes: 4 * GiB },
  sessions: [
    {
      member: { id: "u-bob", name: "Bob" },
      agents: ["Analyst"],
      state: "waiting_approval",
      sandbox: "awake",
      startedAt: "2026-11-28T10:00:00.000Z",
      hibernatesAt: null,
      usage: { cpuCores: 0.5, memoryBytes: 1 * GiB },
    },
    {
      member: { id: "u-alice", name: "Alice" },
      agents: [],
      state: "idle",
      sandbox: "awake",
      startedAt: "2026-11-28T09:00:00.000Z",
      hibernatesAt: new Date(Date.now() + 13 * 60_000 + 5_000).toISOString(),
      usage: { cpuCores: 0.01, memoryBytes: 512 * 2 ** 20 },
    },
  ],
  totals: {
    sessions: 2,
    awakeSandboxes: 2,
    activeRuns: 1,
    usage: { cpuCores: 0.6, memoryBytes: 2 * GiB },
    quota: { cpuCores: 40, memoryBytes: 80 * GiB },
  },
  refreshedAt: "2026-11-28T10:05:00.000Z",
  ...over,
});

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Workspace home: active sessions", () => {
  it("lists member, agent, state, CPU and memory against the limit, and totals against the quota", async () => {
    stubApi({ [TEAM_URL]: [200, teamBody()] });
    renderTeam(<ActiveSessions kind="team" />);
    const table = await screen.findByRole("table", { name: /Active sessions/ });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(
        /Bob.*Analyst.*Waiting for approval.*0\.50 of 2 cores \(25%\).*1 GB of 4 GB \(25%\)/,
      ),
      expect.stringMatching(
        /Alice.*—.*Idle, hibernates in 13 min.*0\.01 of 2 cores \(1%\).*512 MB of 4 GB \(13%\)/,
      ),
    ]);
    const totals = screen.getByText(/2 sessions/);
    expect(totals.textContent).toMatch(/CPU 0\.60 of 40 cores \(2%\)/);
    expect(totals.textContent).toMatch(/memory 2 GB of 80 GB \(3%\)/);
  });

  it("never shows a thread title column", async () => {
    stubApi({ [TEAM_URL]: [200, teamBody()] });
    renderTeam(<ActiveSessions kind="team" />);
    const table = await screen.findByRole("table", { name: /Active sessions/ });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual(["Member", "Agent", "State", "Started", "CPU", "Memory"]);
  });

  it("shows usage as not available with a one-line reason when the metrics API is missing", async () => {
    stubApi({
      [TEAM_URL]: [
        200,
        teamBody({
          metrics: { available: false, reason: "no_metrics_api" },
          sessions: [{ ...teamBody().sessions[0], usage: null }],
          totals: { ...teamBody().totals, usage: null },
        }),
      ],
    });
    renderTeam(<ActiveSessions kind="team" />);
    const notice = await screen.findByRole("status", { name: /CPU and memory not available/ });
    expect(notice.textContent).toMatch(/metrics-server/);
    const table = screen.getByRole("table", { name: /Active sessions/ });
    expect(within(table).getAllByText("Not available")).toHaveLength(2);
  });

  it("says when nothing is running", async () => {
    stubApi({
      [TEAM_URL]: [200, teamBody({ sessions: [], totals: { ...teamBody().totals, sessions: 0 } })],
    });
    renderTeam(<ActiveSessions kind="team" />);
    expect(await screen.findByText(/Nothing is running in this Workspace right now/)).toBeTruthy();
  });

  it("is not shown to someone who does not manage the Workspace", () => {
    const calls = stubApi({});
    renderTeam(<ActiveSessions kind="team" />, { role: "member", permissions: [] });
    expect(screen.queryByRole("region", { name: "Active sessions" })).toBeNull();
    expect(calls).toEqual([]);
  });

  it("refreshes every 20 s while visible and stops while the tab is hidden", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = stubApi({ [TEAM_URL]: [200, teamBody()] });
    renderTeam(<ActiveSessions kind="team" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(calls).toHaveLength(2);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(calls).toHaveLength(2);
    visibility.mockReturnValue("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toHaveLength(3);
  });
});

describe("Workspace home: polling (review L1)", () => {
  it("skips a refresh while the previous request is still pending", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let release: (() => void) | undefined;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        calls.push(url);
        return new Promise<Response>((resolve) => {
          release = () => resolve(new Response(JSON.stringify(teamBody()), { status: 200 }));
        });
      }),
    );
    renderTeam(<ActiveSessions kind="team" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(45_000);
    });
    expect(calls).toHaveLength(1);
    await act(async () => {
      release?.();
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(calls).toHaveLength(2);
  });
});

describe("Site home: active sessions", () => {
  const siteBody = {
    metrics: { available: true },
    workspaces: [
      {
        id: "t-1",
        slug: "finance",
        name: "Finance",
        awakeSandboxes: 2,
        activeRuns: 1,
        usage: { cpuCores: 0.6, memoryBytes: 2 * GiB },
        quota: { cpuCores: 40, memoryBytes: 80 * GiB },
      },
    ],
    nodes: {
      metrics: { available: true },
      items: [
        {
          name: "node-a",
          cpuCores: 2,
          memoryBytes: 4 * GiB,
          cpuAllocatableCores: 8,
          memoryAllocatableBytes: 16 * GiB,
        },
        { name: "node-b", cpuCores: 1, memoryBytes: 1 * GiB },
      ],
    },
    refreshedAt: "2026-11-28T10:05:00.000Z",
  };

  it("totals per Workspace, linking to each, and summarises the nodes", async () => {
    stubApi({ [SITE_URL]: [200, siteBody] });
    renderSite(<ActiveSessions kind="site" />);
    const table = await screen.findByRole("table", { name: /Active sessions by Workspace/ });
    const link = within(table).getByRole("link", { name: "Finance" });
    expect(link.getAttribute("href")).toBe("/admin/site/teams#team-t-1");
    expect(within(table).getAllByRole("row")[1]?.textContent).toMatch(
      /Finance.*2.*1.*0\.60 of 40 cores \(2%\).*2 GB of 80 GB \(3%\)/,
    );
    const nodes = screen.getByRole("table", { name: /Nodes/ });
    const nodeRows = within(nodes).getAllByRole("row").slice(1);
    expect(nodeRows[0]?.textContent).toMatch(
      /node-a.*2\.00 of 8 cores \(25%\).*4 GB of 16 GB \(25%\)/,
    );
    expect(nodeRows[1]?.textContent).toMatch(/node-b.*1\.00 cores.*1 GB/);
  });

  it("is for site admins only", () => {
    const calls = stubApi({});
    renderSite(<ActiveSessions kind="site" />, "user");
    expect(calls).toEqual([]);
  });
});

describe("console overview (KOBE-851)", () => {
  it("shows the Workspace's active sessions on the Team console home", async () => {
    stubApi({ [TEAM_URL]: [200, teamBody()] });
    renderTeam(<ConsoleOverview kind="team" />);
    const region = await screen.findByRole("region", { name: "Active sessions" });
    expect(await within(region).findByRole("table", { name: /Active sessions/ })).toBeTruthy();
  });
});
