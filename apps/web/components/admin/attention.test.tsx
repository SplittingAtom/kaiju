// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ageText, ConsoleAttention } from "./attention";
import { ConsoleOverview } from "./overview";
import { forbidNativeConfirm, renderSite, renderTeam, stubApi } from "./testing";

// KOBE-850 (AO-1): "Needs your attention" on the console homes.

beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const TEAM_URL = "GET /v1/team/attention";
const SITE_URL = "GET /v1/site/attention";
const NOW = Date.parse("2026-11-28T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const queue = (kind: string, count: number, href: string, oldestAt: string | null = null) => ({
  kind,
  category: kind.includes("failing") || kind.includes("budget") ? "attention" : "approval",
  count,
  oldestAt,
  href,
});

describe("ageText", () => {
  it("says how long the oldest item has waited, in words a screen reader reads", () => {
    expect(ageText(new Date(NOW - 30_000).toISOString(), NOW)).toBe("just now");
    expect(ageText(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe("5 min");
    expect(ageText(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe("3 h");
    expect(ageText(daysAgo(3), NOW)).toBe("3 d");
    expect(ageText("not a time", NOW)).toBeNull();
  });
});

describe("Workspace console home", () => {
  const ADMIN = ["team.skills.review", "team.egress.manage", "team.budgets.manage"];

  it("shows one card per non-empty queue with its count, age and Review link", async () => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    stubApi({
      [TEAM_URL]: [
        200,
        {
          queues: [
            queue("skill_reviews", 2, "/admin/team/skill-review", daysAgo(3)),
            queue("egress_requests", 0, "/admin/team/egress"),
            queue("budgets_over_warning", 1, "/admin/team/budgets", daysAgo(0.5)),
          ],
        },
      ],
    });
    renderTeam(<ConsoleOverview kind="team" />, { permissions: ADMIN });
    const area = await screen.findByRole("region", { name: "Needs your attention" });
    const cards = await within(area).findAllByRole("listitem");
    expect(cards).toHaveLength(2);
    const skills = within(area).getByRole("listitem", { name: /Skill versions to review/ });
    expect(skills.textContent).toMatch(/2/);
    expect(skills.textContent).toMatch(/oldest 3 d ago/);
    expect(
      within(skills)
        .getByRole("link", { name: /Review/ })
        .getAttribute("href"),
    ).toBe("/admin/team/skill-review");
    const budget = within(area).getByRole("listitem", { name: /Budgets past the warning/ });
    expect(within(budget).getByRole("link", { name: /Open/ }).getAttribute("href")).toBe(
      "/admin/team/budgets",
    );
    expect(area.textContent).not.toMatch(/access requests/i);
    // The section links stay below.
    expect(screen.getByRole("region", { name: "Workspace settings" })).toBeTruthy();
  });

  it("shows a queue that failed to count as couldn't load, and the other cards as usual", async () => {
    stubApi({
      [TEAM_URL]: [
        200,
        {
          queues: [
            { ...queue("skill_reviews", 0, "/admin/team/skill-review"), count: null, error: true },
            queue("egress_requests", 1, "/admin/team/egress", daysAgo(1)),
          ],
        },
      ],
    });
    renderTeam(<ConsoleAttention kind="team" />, { permissions: ADMIN });
    const failed = await screen.findByRole("listitem", {
      name: "Skill versions to review: couldn't load",
    });
    expect(failed.textContent).toMatch(/Couldn't load this count/);
    expect(failed.textContent).not.toMatch(/oldest/);
    expect(screen.getByRole("listitem", { name: "Internet access requests: 1" })).toBeTruthy();
    expect(screen.queryByText(/Couldn't load what needs attention/)).toBeNull();
  });

  it("says where to look instead of linking when no page shows the detail", async () => {
    stubApi({
      [TEAM_URL]: [200, { queues: [{ ...queue("connectors_failing", 2, ""), href: null }] }],
    });
    renderTeam(<ConsoleAttention kind="team" />, { permissions: ADMIN });
    const card = await screen.findByRole("listitem", { name: "Connectors failing their check: 2" });
    expect(within(card).queryByRole("link")).toBeNull();
    expect(card.textContent).toMatch(/Site admins see which ones/);
  });

  it("says All clear when nothing waits", async () => {
    stubApi({ [TEAM_URL]: [200, { queues: [queue("skill_reviews", 0, "/x")] }] });
    renderTeam(<ConsoleAttention kind="team" />, { permissions: ADMIN });
    expect(await screen.findByText(/All clear/)).toBeTruthy();
  });

  it("is not shown (and not asked for) to a member with no queue to act on", async () => {
    const calls = stubApi({});
    renderTeam(<ConsoleOverview kind="team" />, { permissions: ["team.read", "team.chat"] });
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Needs your attention" })).toBeNull();
    expect(calls.filter((c) => c.url === "/v1/team/attention")).toEqual([]);
  });

  it("sends the team and says so when the counts can't be loaded", async () => {
    const calls = stubApi({ [TEAM_URL]: [500, { code: "internal", message: "boom" }] });
    renderTeam(<ConsoleAttention kind="team" />, { permissions: ADMIN });
    expect(await screen.findByText(/Couldn't load what needs attention/)).toBeTruthy();
    expect(calls[0]?.headers.get("x-kaiju-team")).toBe("t-1");
  });

  it("refreshes every 60 seconds and when the window regains focus", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = stubApi({
      [TEAM_URL]: [
        [200, { queues: [queue("skill_reviews", 1, "/admin/team/skill-review")] }],
        [200, { queues: [queue("skill_reviews", 4, "/admin/team/skill-review")] }],
      ],
    });
    renderTeam(<ConsoleAttention kind="team" />, { permissions: ADMIN });
    await screen.findByRole("listitem", { name: /Skill versions to review: 1/ });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await screen.findByRole("listitem", { name: /Skill versions to review: 4/ });
    const before = calls.length;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(calls.length).toBe(before + 1));
  });
});

describe("Site console home", () => {
  it("shows the Site queues to a Site admin, an unknown kind with a generic label", async () => {
    stubApi({
      [SITE_URL]: [
        200,
        {
          queues: [
            queue("registry_reviews", 3, "/admin/site/skill-review", daysAgo(1)),
            queue("team_reconcile_failed", 1, "/admin/site/teams", daysAgo(0)),
            queue("system_health_problems", 2, "/admin/site/health", daysAgo(1)),
            queue("connector_prompts_review", 2, "/admin/site/connectors", daysAgo(2)),
            queue("connector_resource_templates_review", 3, "/admin/site/connectors", daysAgo(1)),
            queue("something_new", 2, "/admin/site/teams"),
          ],
        },
      ],
    });
    renderSite(<ConsoleOverview kind="site" />);
    const area = await screen.findByRole("region", { name: "Needs your attention" });
    expect(
      within(area).getByRole("listitem", { name: /Skill Registry submissions to review: 3/ }),
    ).toBeTruthy();
    expect(
      within(area).getByRole("listitem", { name: /Team namespaces that failed to reconcile/ }),
    ).toBeTruthy();
    expect(within(area).getByRole("listitem", { name: /Other items: 2/ })).toBeTruthy();
    // KOBE-1026: connector prompts waiting for review, linking to the Connectors page.
    const prompts = within(area).getByRole("listitem", {
      name: /Connector prompts to review: 2/,
    });
    expect(within(prompts).getByRole("link").getAttribute("href")).toBe("/admin/site/connectors");
    // KOBE-1122: connector resource templates, new or changed, waiting for review.
    const resources = within(area).getByRole("listitem", {
      name: /Connector resource templates to review: 3/,
    });
    expect(within(resources).getByRole("link").getAttribute("href")).toBe("/admin/site/connectors");
    const result = await axe.run(area, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    // KOBE-931: red System health rows, linking to the page (no email, D5).
    const health = within(area).getByRole("listitem", { name: /System health problems: 2/ });
    expect(within(health).getByRole("link").getAttribute("href")).toBe("/admin/site/health");
  });

  it("is shown to a Skill reviewer, not to a plain user", async () => {
    stubApi({ [SITE_URL]: [200, { queues: [] }] });
    renderSite(<ConsoleAttention kind="site" />, "user", ["skill_reviewer"]);
    expect(await screen.findByText(/All clear/)).toBeTruthy();
    cleanup();
    renderSite(<ConsoleAttention kind="site" />, "user");
    expect(screen.queryByRole("region", { name: "Needs your attention" })).toBeNull();
  });
});
