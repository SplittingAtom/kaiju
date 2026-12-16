import type { Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-978: the console homes' sparklines. On the Workspace home (`/admin/team`) every numeric
 * Health and usage tile leads with its total over the range, the change against the period before
 * and a sparkline whose days show on focus; the 7d | 30d switch changes them all, is remembered
 * across a reload and applies on the Site home (`/admin/site`) too. `KAIJU_USER` must be a team
 * admin of the active Workspace and a site admin (as for admin-summary.spec.ts). It puts the
 * switch back on 7d at the end.
 */
const NUMERIC_TILES = [
  ["Conversations and runs", "Runs by day"],
  ["Failures", "Failed runs by day"],
  ["Tokens and spend", "Spend by day"],
  ["Approvals", "Approvals asked by day"],
  ["Model provider errors", "Provider errors by day"],
] as const;
/** The layout preferences are saved 600 ms after a change. */
const SAVE_SETTLE_MS = 1_500;

async function tilesOf(page: Page, url: string) {
  await page.goto(url);
  const area = page.getByRole("region", { name: "Health and usage" });
  await expect(area).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(area.getByRole("listitem", { name: "Conversations and runs" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  return area;
}

test("console tiles show sparklines and a remembered 7d | 30d switch", async ({ chat, page }) => {
  test.setTimeout(240_000);
  await chat.open();

  const area = await tilesOf(page, "/admin/team");
  const range = area.getByRole("group", { name: "Trend range" });
  const seven = range.getByRole("button", { name: "7d" });
  const thirty = range.getByRole("button", { name: "30d" });
  if ((await thirty.getAttribute("aria-pressed")) === "true") {
    await seven.click();
    await page.waitForTimeout(SAVE_SETTLE_MS);
  }
  await expect(seven).toHaveAttribute("aria-pressed", "true");

  for (const [tile, line] of NUMERIC_TILES) {
    const card = area.getByRole("listitem", { name: tile });
    await expect(card).toContainText("over 7 calendar days");
    await expect(card.getByRole("group", { name: line })).toBeVisible();
  }
  // No sparkline where the tile has no single number.
  await expect(
    area.getByRole("listitem", { name: "Most used skills" }).getByRole("group"),
  ).toHaveCount(0);

  // Each day's value on focus; the arrow keys move along the days, Escape hides it.
  const runsLine = area.getByRole("group", { name: "Runs by day", exact: true });
  await runsLine.focus();
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveText(/^\w{3}, \w{3} \d{1,2}: [\d,]+ runs?$/);
  const today = await tip.textContent();
  await page.keyboard.press("ArrowLeft");
  await expect(tip).not.toHaveText(today ?? "");
  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);

  // 30 days: every tile follows, and the choice outlives a reload.
  await thirty.click();
  await expect(thirty).toHaveAttribute("aria-pressed", "true");
  for (const [tile] of NUMERIC_TILES) {
    await expect(area.getByRole("listitem", { name: tile })).toContainText(
      "over 30 calendar days",
      {
        timeout: SHELL_TIMEOUT_MS,
      },
    );
  }
  await page.waitForTimeout(SAVE_SETTLE_MS);
  const again = await tilesOf(page, "/admin/team");
  await expect(again.getByRole("button", { name: "30d" })).toHaveAttribute("aria-pressed", "true");
  await expect(again.getByRole("listitem", { name: "Conversations and runs" })).toContainText(
    "over 30 calendar days",
  );

  // The Site home uses the same choice and shows the summed sparklines.
  const site = await tilesOf(page, "/admin/site");
  await expect(site.getByRole("button", { name: "30d" })).toHaveAttribute("aria-pressed", "true");
  await expect(site.getByRole("group", { name: "Runs by day", exact: true })).toBeVisible();
  await expect(site.getByRole("listitem", { name: "Conversations and runs" })).toContainText(
    "over 30 calendar days",
  );

  // Back to the default.
  await site.getByRole("button", { name: "7d" }).click();
  await expect(site.getByRole("listitem", { name: "Conversations and runs" })).toContainText(
    "over 7 calendar days",
    { timeout: SHELL_TIMEOUT_MS },
  );
  await page.waitForTimeout(SAVE_SETTLE_MS);
});
