// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { answerConfirm, forbidNativeConfirm, renderTeam, stubApi, summary } from "../admin/testing";
import { page, row } from "./roster-fixtures";
import { MEMBER, Page, ROSTER, rowAction, rowActions, rowOf, SITE_ADMIN } from "./roster-testing";

/**
 * KOBE-891: the Agents page's Site tab as tiles. Each tile shows the agent, its version, status and
 * Orbit score; site admins see each gallery agent's usage across every Workspace (30 days) and the
 * gallery actions in the tile's menu. Team and Personal tabs keep their rows.
 */

beforeEach(() => {
  forbidNativeConfirm();
  localStorage.clear();
  window.history.replaceState(null, "", "/agents");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const KAIJU = row({
  agentId: "g-1",
  kind: "gallery",
  name: "Kaiju",
  slug: "kaiju",
  description: "The site's general assistant.",
  icon: "sparkles",
  ownerUserId: null,
  ownerName: null,
  actions: { viewDefinition: true, edit: true, fork: true },
});
const IDLE = row({
  ...KAIJU,
  agentId: "g-2",
  name: "Idle",
  slug: "idle",
  icon: undefined,
});

const STATE = {
  key: "kaiju",
  generation: 3,
  customized: true,
  customizedAt: "2026-10-30T10:00:00Z",
  customizedBy: "u-me",
  customizedFromGeneration: 3,
  updateAvailable: false,
};
const summaryOf = (id: string, slug: string, gallery: typeof STATE | null) => ({
  id,
  scope: "gallery",
  slug,
  name: slug,
  status: "active",
  ownerUserId: null,
  currentVersion: 2,
  revision: 1,
  updatedAt: "2026-11-01T10:00:00Z",
  canEdit: true,
  starters: [],
  gallery,
});
const ADMIN_LIST = [
  200,
  { agents: [summaryOf("g-1", "kaiju", STATE), summaryOf("g-2", "idle", null)] },
] as const;

const METRICS = [
  200,
  {
    windowDays: 30,
    since: "2026-11-05T12:00:00.000Z",
    generatedAt: "2026-12-05T12:00:00.000Z",
    agents: [
      {
        agentId: "g-1",
        runs: 1234,
        lastRunAt: "2026-12-04T09:00:00.000Z",
        tokens: 1_200_000,
        workspaces: 3,
        schedules: { active: 1, paused: 2 },
      },
      {
        agentId: "g-2",
        runs: 0,
        lastRunAt: null,
        tokens: 0,
        workspaces: 0,
        schedules: { active: 0, paused: 0 },
      },
    ],
  },
] as const;

const SCORES = [
  200,
  {
    scores: [
      {
        agentId: "g-1",
        version: 2,
        status: "passed",
        attackSuccessRate: 0.04,
        attempts: 25,
        threshold: 0.2,
        evaluatedAt: "2026-11-20T10:00:00Z",
      },
    ],
  },
] as const;

const usageOf = (tile: HTMLElement) =>
  within(tile).getByRole("region", { name: "Usage in all Workspaces, last 30 days" });

describe("Site tab tiles as a site admin (ac-1, ac-2)", () => {
  it("shows one tile per agent with identity, version, status, score and site-wide usage", async () => {
    const calls = stubApi({
      [ROSTER("site")]: [200, page("site", [KAIJU, IDLE])],
      "GET /v1/site/gallery/agents": ADMIN_LIST,
      "GET /v1/site/gallery/agents/metrics": METRICS,
      "GET /v1/agents/gallery-scores": SCORES,
    });
    renderTeam(<Page search="tab=site" />, SITE_ADMIN);
    const list = await screen.findByRole("list", { name: "Agents for every team" });
    expect(within(list).getAllByRole("article")).toHaveLength(2);
    expect(screen.queryByRole("table")).toBeNull();

    const kaiju = await rowOf("Kaiju");
    expect(within(kaiju).getByText("The site's general assistant.")).toBeTruthy();
    expect(within(kaiju).getByText("Kaiju gallery")).toBeTruthy();
    expect(within(kaiju).getByText("Active")).toBeTruthy();
    expect(await within(kaiju).findByText("Customized")).toBeTruthy();
    expect(within(kaiju).getByRole("link", { name: /^v2/ })).toBeTruthy();
    expect(await within(kaiju).findByText("4% attacks succeeded (passed)")).toBeTruthy();
    // The score's date.
    expect(kaiju.querySelector('time[datetime="2026-11-20T10:00:00Z"]')).not.toBeNull();

    const usage = await waitFor(() => usageOf(kaiju));
    expect(await within(usage).findByText("1,234")).toBeTruthy();
    expect(within(usage).getByText("1,200,000 tokens")).toBeTruthy();
    expect(within(usage).getByText("3")).toBeTruthy();
    expect(within(usage).getByText("1 active")).toBeTruthy();
    expect(within(usage).getByText(", 2 paused")).toBeTruthy();
    expect(within(usage).getByRole("time")).toBeTruthy();

    const idle = usageOf(await rowOf("Idle"));
    expect(within(idle).getByText("0 active")).toBeTruthy();
    expect(within(idle).queryByText(/paused/)).toBeNull();
    expect(summary(calls)).toContain("GET /v1/site/gallery/agents/metrics");
  });

  it("opens the gallery editor from the name, which comes first in keyboard order", async () => {
    stubApi({
      [ROSTER("site")]: [200, page("site", [KAIJU])],
      "GET /v1/site/gallery/agents": ADMIN_LIST,
      "GET /v1/site/gallery/agents/metrics": METRICS,
    });
    renderTeam(<Page search="tab=site" />, SITE_ADMIN);
    const kaiju = await rowOf("Kaiju");
    const name = within(kaiju).getByRole("link", { name: "Kaiju (open the gallery editor)" });
    expect(name.getAttribute("href")).toBe("/admin/site/gallery/g-1");
    expect(within(kaiju).getByRole("heading", { level: 3 }).contains(name)).toBe(true);
    expect(kaiju.getAttribute("aria-labelledby")).toBe(
      within(kaiju).getByRole("heading", { level: 3 }).id,
    );
    // Reading order: the name, the menu, then the version link.
    const focusable = Array.from(kaiju.querySelectorAll<HTMLElement>("a, button")).map(
      (e) => e.getAttribute("aria-label") ?? e.textContent,
    );
    expect(focusable).toEqual([
      "Kaiju (open the gallery editor)",
      "Actions for Kaiju",
      "v2 (version history of Kaiju)",
    ]);
  });

  it("compares with the repository and resets from the tile's menu", async () => {
    const calls = stubApi({
      [ROSTER("site")]: [200, page("site", [KAIJU])],
      "GET /v1/site/gallery/agents": [
        ADMIN_LIST,
        [200, { agents: [summaryOf("g-1", "kaiju", { ...STATE, customized: false })] }],
      ],
      "GET /v1/site/gallery/agents/metrics": METRICS,
      "GET /v1/site/gallery/agents/g-1/compare": [
        200,
        {
          gallery: STATE,
          repository: { frontmatter: {}, prompt: "new", file: "repository file", generation: 3 },
          current: { frontmatter: {}, prompt: "old", file: "current file", version: 2 },
        },
      ],
      "POST /v1/site/gallery/agents/g-1/reset": [200, { agent: { id: "g-1" } }],
    });
    renderTeam(<Page search="tab=site" />, SITE_ADMIN);
    await within(await rowOf("Kaiju")).findByText("Customized");
    await rowAction("Kaiju", "Compare with repository");
    const dialog = await screen.findByRole("dialog", {
      name: "Compare Kaiju with the repository",
    });
    expect(await within(dialog).findByText("repository file")).toBeTruthy();
    expect(within(dialog).getByText("current file")).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    await rowAction("Kaiju", "Reset to repository…");
    await answerConfirm("Reset Kaiju to the repository definition?", "Reset to repository");
    expect(await screen.findByText("Reset Kaiju to the repository definition.")).toBeTruthy();
    expect(summary(calls)).toContain("POST /v1/site/gallery/agents/g-1/reset");
    await waitFor(() => expect(screen.queryByText("Customized")).toBeNull());
    expect(await rowActions("Kaiju")).not.toContain("Reset to repository…");
  });

  it("says so when the usage cannot be loaded, and keeps the tiles", async () => {
    stubApi({
      [ROSTER("site")]: [200, page("site", [KAIJU])],
      "GET /v1/site/gallery/agents": ADMIN_LIST,
      "GET /v1/site/gallery/agents/metrics": [500, { code: "internal", message: "Down." }],
    });
    renderTeam(<Page search="tab=site" />, SITE_ADMIN);
    expect(await screen.findByText("Usage across Workspaces could not be loaded.")).toBeTruthy();
    expect(await rowOf("Kaiju")).toBeTruthy();
  });
});

describe("Site tab tiles as a member, and the other tabs (ac-1, ac-4)", () => {
  it("shows tiles without site-wide usage and never asks for it", async () => {
    const calls = stubApi({
      [ROSTER("site")]: [
        200,
        page("site", [{ ...KAIJU, actions: { ...KAIJU.actions, edit: false } }]),
      ],
      [ROSTER("team")]: [200, page("team", [row({ name: "Triage", kind: "team_owned" })])],
    });
    renderTeam(<Page search="tab=site" />, MEMBER);
    const kaiju = await rowOf("Kaiju");
    expect(kaiju.tagName).toBe("ARTICLE");
    expect(within(kaiju).queryByRole("region")).toBeNull();
    expect(within(kaiju).getByRole("link", { name: "Kaiju (view)" }).getAttribute("href")).toBe(
      "/agents/g-1",
    );
    expect(summary(calls)).not.toContain("GET /v1/site/gallery/agents/metrics");

    await userEvent.click(screen.getByRole("tab", { name: "Team" }));
    expect((await rowOf("Triage")).tagName).toBe("TR");
  });
});
