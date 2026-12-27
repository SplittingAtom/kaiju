// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HealthCheck, SystemHealth } from "../../../lib/admin/api/site/system-health";
import { renderSite, stubApi } from "../testing";
import { POLL_MS, SystemHealthPage } from "./system-health-page";
import { agoText, historyText } from "./system-health-parts";

/** Site console → System → System health (KOBE-931, SH-4 ac-1). */

const URL = "GET /v1/site/system-health";
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const strip = (...tail: (HealthCheck["status"] | null)[]) => [
  ...Array<HealthCheck["status"] | null>(96 - tail.length).fill("green"),
  ...tail,
];

const check = (c: Partial<HealthCheck> & Pick<HealthCheck, "id" | "card" | "status">) =>
  ({
    title: c.id,
    label: `${c.id} label`,
    value: null,
    threshold: null,
    href: null,
    docs: `/docs/admin/system-health#${c.id.replaceAll("_", "-")}`,
    checkedAt: ago(40_000),
    changedAt: ago(3_600_000),
    history: strip(),
    ...c,
  }) as HealthCheck;

const BODY: SystemHealth = {
  status: "red",
  checkedAt: ago(40_000),
  cards: [
    {
      id: "compute",
      title: "Compute",
      status: "red",
      summary: "Kaiju services: web not running",
      checkedAt: ago(40_000),
    },
    { id: "storage", title: "Storage", status: "green", summary: "1 check OK", checkedAt: null },
    {
      id: "database",
      title: "Database",
      status: "yellow",
      summary: "Postgres: slow",
      checkedAt: null,
    },
    { id: "services", title: "Services", status: "unknown", summary: "x", checkedAt: null },
    { id: "security", title: "Security", status: "green", summary: "y", checkedAt: null },
  ],
  checks: [
    check({
      id: "deployments",
      title: "Kaiju services",
      card: "compute",
      status: "red",
      label: "web not running",
      threshold: "Problem: a service with no replica available",
      history: strip("red", "red"),
    }),
    check({
      id: "node_allocation",
      title: "Node capacity",
      card: "compute",
      status: "green",
      href: "/admin/site/teams",
      value: "40 %",
    }),
    check({ id: "object_store", title: "Object storage", card: "storage", status: "green" }),
    check({
      id: "node_disk",
      title: "Node disks",
      card: "storage",
      status: "not_configured",
      label: "Prometheus not configured",
      threshold: "Problem: 90 % full",
      history: strip("not_configured"),
    }),
    check({ id: "postgres", title: "Postgres", card: "database", status: "yellow" }),
    check({ id: "mail", title: "Mail", card: "services", status: "unknown" }),
    check({ id: "tls_expiry", title: "TLS", card: "security", status: "green" }),
  ],
  history: { start: ago(86_400_000), cellMinutes: 15 },
  refreshSeconds: 30,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("System health page", () => {
  it("shows the overall status, five cards with a status each, and rows grouped by card", async () => {
    stubApi({ [URL]: [200, BODY] });
    renderSite(<SystemHealthPage />);
    expect(await screen.findByText("Overall:")).toBeTruthy();
    const summary = screen.getByRole("region", { name: "Summary" });
    const cards = within(summary).getAllByRole("listitem");
    expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Compute: Problem",
      "Storage: OK",
      "Database: Warning",
      "Services: Unknown",
      "Security: OK",
    ]);
    // A card scrolls to its rows.
    expect(
      within(cards[0] as HTMLElement)
        .getByRole("link")
        .getAttribute("href"),
    ).toBe("#health-compute");
    const compute = screen.getByRole("region", { name: "Compute" });
    const rows = within(compute).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.getAttribute("data-check"))).toEqual([
      "deployments",
      "node_allocation",
    ]);
    // Status as text and icon; threshold, strip and where to fix it.
    const red = rows[0] as HTMLElement;
    expect(within(red).getByText("Problem")).toBeTruthy();
    expect(within(red).getByText("Problem: a service with no replica available")).toBeTruthy();
    expect(within(red).getByRole("img").getAttribute("aria-label")).toBe(
      "Last 24 hours in 15-minute periods: Problem 2, OK 94",
    );
    expect(
      within(red).getByRole("link", { name: "Guide: Kaiju services" }).getAttribute("href"),
    ).toBe("/docs/admin/system-health#deployments");
    const capacity = rows[1] as HTMLElement;
    expect(
      within(capacity)
        .getByRole("link", { name: "Open the page for Node capacity" })
        .getAttribute("href"),
    ).toBe("/admin/site/teams");
    expect(within(capacity).getByText("Value: 40 %")).toBeTruthy();
  });

  it("lists a not configured row last with its reason, neutral and without a threshold", async () => {
    stubApi({ [URL]: [200, BODY] });
    renderSite(<SystemHealthPage />);
    const storage = await screen.findByRole("region", { name: "Storage" });
    const rows = within(storage).getAllByRole("row").slice(1);
    const last = rows.at(-1) as HTMLElement;
    expect(last.getAttribute("data-check")).toBe("node_disk");
    expect(within(last).getByText("Not configured")).toBeTruthy();
    expect(within(last).getByText("Prometheus not configured")).toBeTruthy();
    expect(last.className).toContain("text-console-muted");
    expect(within(last).queryByText("Problem: 90 % full")).toBeNull();
  });

  it("refreshes, and says when the Site refreshed less than 30 s ago", async () => {
    const calls = stubApi({
      [URL]: [200, BODY],
      "POST /v1/site/system-health/refresh": [
        [200, { ...BODY, refreshed: true }],
        [200, { ...BODY, refreshed: false }],
      ],
    });
    renderSite(<SystemHealthPage />);
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Refresh" });
    await user.click(button);
    expect(await screen.findByText("Checked again just now.")).toBeTruthy();
    await user.click(button);
    expect(
      await screen.findByText("Checked less than 30 s ago: showing the latest results."),
    ).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  it("polls every 30 s while the tab is visible", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = stubApi({ [URL]: [200, BODY] });
    renderSite(<SystemHealthPage />);
    await screen.findByText("Overall:");
    const before = calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    });
    await waitFor(() => expect(calls.length).toBe(before + 1));
  });

  it("loads the Details tables when opened", async () => {
    stubApi({
      [URL]: [200, BODY],
      "GET /v1/site/system-health/details": [
        200,
        {
          nodes: {
            available: true,
            rows: [
              {
                name: "node-a",
                ready: true,
                pressures: [],
                cpuShare: 0.4,
                memoryShare: 0.25,
                diskShare: null,
              },
            ],
          },
          services: { available: false, reason: "Not visible to Kaiju" },
        },
      ],
    });
    renderSite(<SystemHealthPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByText("Details: nodes and services"));
    const nodes = await screen.findByRole("table", { name: "Nodes" });
    expect(within(nodes).getByText("node-a")).toBeTruthy();
    expect(within(nodes).getByText("40 %")).toBeTruthy();
    expect(screen.getByText("Kaiju services: Not visible to Kaiju")).toBeTruthy();
  });

  it("has no axe violations (WCAG 2.1 A and AA)", async () => {
    stubApi({ [URL]: [200, { ...BODY, testOverride: null }] });
    const { container } = renderSite(<SystemHealthPage />);
    await screen.findByText("Overall:");
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      // No layout in the test DOM: contrast is checked by the theme tests and the browser spec.
      rules: { "color-contrast": { enabled: false } },
    });
    expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe("text helpers", () => {
  it("says how long ago, and what a strip held", () => {
    expect(agoText(new Date(NOW - 40_000).toISOString(), NOW)).toBe("40 s ago");
    expect(agoText(new Date(NOW - 5 * 60_000).toISOString(), NOW)).toBe("5 min ago");
    expect(agoText(null, NOW)).toBe("not yet");
    expect(historyText([null, "green", "red"])).toBe(
      "Last 24 hours in 15-minute periods: Problem 1, OK 1, no result 1",
    );
  });
});
