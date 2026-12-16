import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-972: the shared audit log viewer on both panes, the Site log (`/admin/site/audit`) and the
 * workspace's Audit view (`/admin/team/audit`). Read-only apart from the `audit.exported` event
 * one CSV export records per pane. `KAIJU_USER` must be the site Owner (or an Admin) and a team
 * admin of the active team, on a site with some audit events. Spends no tokens. Run on gate1:
 * `npx playwright test audit-log-viewer`.
 */

const PANES = [
  { path: "/admin/site/audit", title: "Audit log", api: "/v1/site/audit", site: true },
  { path: "/admin/team/audit", title: "Audit view", api: "/v1/team/audit", site: false },
] as const;

async function open(page: Page, path: string, title: string) {
  await page.goto(path);
  await expect(panelOf(page).getByRole("heading", { level: 1, name: title })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  const grid = panelOf(page).getByRole("grid", { name: "Audit events, newest first" });
  await expect(grid).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  return grid;
}

for (const pane of PANES) {
  test(`${pane.title}: search, presets, details, permalink, Follow and export`, async ({
    page,
  }) => {
    const grid = await open(page, pane.path, pane.title);
    const panel = panelOf(page);
    await expect(grid.getByRole("columnheader", { name: "Workspace" })).toHaveCount(
      pane.site ? 1 : 0,
    );

    // `/` finds the search; the server searches and the search shows as a chip.
    await panel.getByRole("heading", { level: 1 }).click();
    await page.keyboard.press("/");
    const search = panel.getByRole("searchbox", { name: "Search" });
    await expect(search).toBeFocused();
    const searched = page.waitForResponse(
      (r) => r.url().includes(`${pane.api}?`) && r.url().includes("q=sign"),
    );
    await search.fill("sign");
    await search.press("Enter");
    expect((await searched).status()).toBe(200);
    // The search stays out of the URL (it may name people); the chip shows it.
    await expect(page).not.toHaveURL(/[?&]q=/);
    const chip = panel.getByRole("button", { name: "Remove filter Search: sign" });
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(chip).toHaveCount(0);

    // A time preset becomes a start time on the server.
    await panel.getByLabel("Time").selectOption("24h");
    const preset = page.waitForResponse(
      (r) => r.url().includes(`${pane.api}?`) && r.url().includes("since="),
    );
    await panel.getByRole("button", { name: "Apply", exact: true }).click();
    expect((await preset).status()).toBe(200);
    await expect(page).toHaveURL(/range=24h/);
    await panel.getByRole("button", { name: "Remove filter Time: last 24 hours" }).click();
    await expect(grid).toBeVisible();

    // Keyboard: j moves, Enter opens the details with the JSON; the URL is the permalink.
    await grid.focus();
    await page.keyboard.press("j");
    await page.keyboard.press("k");
    await page.keyboard.press("Enter");
    const details = page.locator("[data-slot=console-side-panel]");
    await expect(details).toBeVisible();
    await expect(details.getByRole("group", { name: "Event as JSON" })).toBeVisible();
    await expect(page).toHaveURL(/[?&]event=[0-9a-f-]{36}/);
    const permalink = page.url();
    await page.keyboard.press("Escape");
    await expect(details).toHaveCount(0);
    await expect(grid).toBeFocused();

    // The permalink opens the same event on a fresh load.
    await page.goto(permalink);
    await expect(
      page.locator("[data-slot=console-side-panel]").getByRole("group", { name: "Event as JSON" }),
    ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await page.keyboard.press("Escape");

    // Follow asks for events after the newest one shown.
    const tail = page.waitForResponse(
      (r) => r.url().includes(`${pane.api}?`) && r.url().includes("after="),
      { timeout: 20_000 },
    );
    const follow = panel.getByRole("button", { name: "Follow" });
    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed", "true");
    expect((await tail).status()).toBe(200);
    await follow.click();
    await expect(follow).toHaveAttribute("aria-pressed", "false");

    // Export of the filtered view downloads a CSV.
    const download = page.waitForEvent("download");
    await panel
      .getByRole("group", { name: "Export the filtered view" })
      .getByRole("button", { name: "CSV" })
      .click();
    expect((await download).suggestedFilename()).toMatch(/^kaiju-audit-\d{4}-\d{2}-\d{2}\.csv$/);
  });
}
