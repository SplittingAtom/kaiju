import { expect, test, type Page } from "@playwright/test";
import { pageAlerts } from "./support/alerts.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * The console sections that were "coming soon" although their tickets were done (KOBE-291): the
 * Site audit log, Site backup and restore, and the Team inventory (its agents on the Agents
 * page's Team tab since KOBE-570). Read-only: it applies a filter
 * and clears it, nothing else. `KAIJU_USER` must be the site Owner (or an Admin) and a team admin
 * of the active team. Spends no tokens. Run on gate1: `npx playwright test console-sections`.
 */

async function open(page: Page, path: string, title: string): Promise<void> {
  await page.goto(path);
  await expect(panelOf(page).getByRole("heading", { level: 1, name: title })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(panelOf(page).getByText(/coming in KOBE-/i)).toHaveCount(0);
  await expect(
    panelOf(page)
      .getByRole("status")
      .filter({ hasText: /^Loading/ }),
  ).toHaveCount(0, {
    timeout: SHELL_TIMEOUT_MS,
  });
}

test("Site audit log: events, filters and the chain status", async ({ page }) => {
  await open(page, "/admin/site/audit", "Audit log");
  const chain = panelOf(page).getByRole("region", { name: "Chain integrity" });
  // Never checked on open: only Verify chain runs it (the server allows 3 a minute).
  await expect(chain.getByText("Not verified yet.")).toBeVisible();
  await chain.getByRole("button", { name: "Verify chain" }).click();
  await expect(
    chain.getByText(/Chain verified|The chain is broken|^Try again in a minute/).first(),
  ).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(chain.getByText("The chain is broken")).toHaveCount(0);

  const events = panelOf(page).getByRole("grid", { name: "Audit events, newest first" });
  await expect(events).toBeVisible();
  await panelOf(page).getByLabel("Category").selectOption("auth");
  const filtered = page.waitForResponse(
    (r) => r.url().includes("/v1/site/audit?") && r.url().includes("category=auth"),
  );
  await panelOf(page).getByRole("button", { name: "Apply", exact: true }).click();
  expect((await filtered).status()).toBe(200);
  await expect(
    events.or(panelOf(page).getByText("No events match these filters.").first()),
  ).toBeVisible();
  // The server filtered: every action shown is in the auth category (KOBE-972 rows: one line).
  await expect(async () => {
    const actions = await events
      .getByRole("row")
      .locator("[role=gridcell]:nth-child(4)")
      .allTextContents();
    expect(actions.filter((a) => !a.startsWith("auth."))).toEqual([]);
  }).toPass();
  await panelOf(page).getByRole("button", { name: "Clear" }).click();
  await expect(events).toBeVisible();
});

test("Site backup and restore: status and steps", async ({ page }) => {
  await open(page, "/admin/site/backup", "Backup and restore");
  await expect(
    panelOf(page).getByRole("note").filter({ hasText: "Kaiju can't see your backups" }),
  ).toBeVisible();
  await expect(
    panelOf(page)
      .getByText(/No restore has been recorded on this site\.|Restored/)
      .first(),
  ).toBeVisible();
  await expect(panelOf(page).getByText(/^(Running|Paused)$/)).toBeVisible();
  await expect(panelOf(page).getByLabel("Take a backup")).toContainText("kaiju backup --out");
  await expect(panelOf(page).getByLabel("Restore a backup")).toContainText("kaiju restore --from");
});

// The Inventory's agents moved to the Agents page's Team tab (KOBE-570, AR12): its columns there.
const TEAM_TABLE = /^Agents of /;

test("Team inventory: skills and connectors, and a pointer for the agents", async ({ page }) => {
  await open(page, "/admin/team/inventory", "Inventory");
  for (const name of ["Agents", "Skills", "Connectors"]) {
    await expect(panelOf(page).getByRole("region", { name })).toBeVisible();
  }
  await expect(
    panelOf(page).getByRole("link", { name: "Agents page, Team tab", exact: true }),
  ).toHaveAttribute("href", "/agents?tab=team");
  await expect(pageAlerts(page)).toHaveCount(0);
});

test("Team tab: the Inventory's columns for team admins", async ({ page }) => {
  await open(page, "/agents?tab=team", "Agents");
  const table = panelOf(page).getByRole("table", { name: TEAM_TABLE });
  await expect(
    table.or(panelOf(page).getByText("Nothing is on this team's roster yet.")),
  ).toBeVisible();
  if ((await table.count()) > 0) {
    for (const column of ["Runs", "Last run", "Tokens", "Schedules", "Orbit score"]) {
      await expect(table.getByRole("columnheader", { name: column, exact: true })).toBeVisible();
    }
  }
  // Not panelOf(page).getByRole("alert"): Next's route announcer is one, empty or naming the page.
  await expect(pageAlerts(page)).toHaveCount(0);
});

/** How far the table whose caption starts with `name`: its scroll box, and the page, are wider than their views. */
async function overflow(page: Page, name: string) {
  return page.evaluate((caption) => {
    const wrapper = [...document.querySelectorAll<HTMLElement>('[data-slot="console-table"]')].find(
      (w) => w.querySelector("caption")?.textContent?.startsWith(caption),
    );
    const root = document.documentElement;
    return {
      table: wrapper ? wrapper.scrollWidth - wrapper.clientWidth : -1,
      page: root.scrollWidth - root.clientWidth,
    };
  }, name);
}

/**
 * KOBE-306, asserted on layout rather than the team's data (names, counts and dates vary): the
 * page never scrolls sideways, the table either fits or is its own named scroll region (scrolls,
 * never clips), every row's ⋯ button can be brought fully into view, and the fixed-width cells
 * stay compact (dates on one line, the ⋯ button the only action control).
 */
async function checkAgentTable(page: Page): Promise<void> {
  const table = panelOf(page).getByRole("table", { name: TEAM_TABLE });
  const scroll = await overflow(page, "Agents of ");
  expect(scroll.page).toBe(0);
  if (scroll.table > 0) {
    await expect(panelOf(page).getByRole("region", { name: TEAM_TABLE })).toBeVisible();
  }
  await expect(table.getByRole("button", { name: /to Orbit$|^Suspend|^Reactivate/ })).toHaveCount(
    0,
  );
  for (const menu of await table.getByRole("button", { name: /^Actions for / }).all()) {
    await menu.scrollIntoViewIfNeeded();
    await expect(menu).toBeInViewport({ ratio: 1 });
  }
  for (const time of await table.locator("time").all()) {
    // One line on screen; the full date for screen readers (visually hidden text).
    expect((await time.boundingBox())?.height ?? 0).toBeLessThan(30);
    await expect(time.locator(".sr-only")).not.toBeEmpty();
  }
}

test("Team tab: the agent table scrolls in its box, never the page, at 1280 and 390 px", async ({
  page,
}) => {
  await open(page, "/agents?tab=team", "Agents");
  const table = panelOf(page).getByRole("table", { name: TEAM_TABLE });
  await expect(
    table.or(panelOf(page).getByText("Nothing is on this team's roster yet.")),
  ).toBeVisible();
  // Rows are the team's own; with none there is no table to lay out (the page check still runs).
  if ((await table.count()) === 0) {
    expect((await overflow(page, "Agents of ")).page).toBe(0);
    return;
  }
  await checkAgentTable(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await checkAgentTable(page);
});
