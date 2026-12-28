import type { Locator } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-852 ac-4: after a conversation the Workspace home (`/admin/team`) shows the Health and
 * usage tiles populated (at least one run and one conversation in the last 24 hours, tokens
 * counted), each with a Details link; the Site home (`/admin/site`) shows the summed tiles, the
 * top Workspaces and the system health summary with a text status per check. `KAIJU_USER` must be
 * a team admin of the active Workspace and a site admin (as for consoles.spec.ts). Read-only
 * apart from the one conversation. The server caches the tiles for 60 s, so allow a refresh.
 */
const PROMPT = "No tools. Reply with the single word BRAVO.";
/** One server cache period plus one page refresh. */
const TILES_TIMEOUT_MS = 150_000;
const STATUS = /^(OK|Warning|Problem|Unknown)$/;

/** The 24 h figure of a tile's row (`<th>label</th><td>24 h</td><td>7 d</td>`). */
const dayFigure = (tile: Locator, label: string) =>
  tile
    .getByRole("row", { name: new RegExp(`^${label}`) })
    .getByRole("cell")
    .first();

test("a conversation fills the Health and usage tiles on the Workspace and Site homes", async ({
  chat,
  page,
}) => {
  test.setTimeout(TILES_TIMEOUT_MS * 3);
  await chat.open();
  await chat.ask(PROMPT);

  // Workspace home: runs and tokens counted for the last 24 hours, every tile with its link.
  await expect(async () => {
    await page.goto("/admin/team");
    const area = page.getByRole("region", { name: "Health and usage" });
    await expect(area).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const runs = area.getByRole("listitem", { name: "Conversations and runs" });
    await expect(dayFigure(runs, "Runs")).not.toHaveText("0", { timeout: 5_000 });
    await expect(dayFigure(runs, "Conversations")).not.toHaveText("0");
    const usage = area.getByRole("listitem", { name: "Tokens and spend" });
    await expect(dayFigure(usage, "Tokens")).not.toHaveText("0");
  }).toPass({ timeout: TILES_TIMEOUT_MS, intervals: [10_000] });
  const area = page.getByRole("region", { name: "Health and usage" });
  for (const name of [
    "Conversations and runs",
    "Failures",
    "Tokens and spend",
    "Approvals",
    "Model provider errors",
    "Most used skills",
  ]) {
    const tile = area.getByRole("listitem", { name });
    await expect(tile).toBeVisible();
    await expect(tile).toContainText("24 h");
    await expect(tile.getByRole("link", { name: /Details/ })).toHaveAttribute("href", /^\/admin\//);
  }
  await expect(area.getByRole("listitem", { name: /couldn't load/ })).toHaveCount(0);

  // Site home: summed tiles, the top Workspaces and a system health status per check.
  await page.goto("/admin/site");
  const site = page.getByRole("region", { name: "Health and usage" });
  await expect(site).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(
    dayFigure(site.getByRole("listitem", { name: "Conversations and runs" }), "Runs"),
  ).not.toHaveText("0", { timeout: TILES_TIMEOUT_MS });
  await expect(site.getByRole("listitem", { name: "Top Workspaces (7 days)" })).toContainText(
    "By spend",
  );
  const health = site.getByRole("listitem", { name: "System health" });
  await expect(health).toContainText(/Overall: (OK|Warning|Problem|Unknown)/);
  for (const check of [
    "Nodes",
    "Kaiju services",
    "Postgres",
    "Workspace namespaces",
    "Model providers",
  ]) {
    // The check's own title, anchored: "Images on nodes:" (KOBE-929) also holds "nodes:".
    const title = page.locator("span", { hasText: new RegExp(`^${check}:`) });
    const line = health.getByRole("listitem").filter({ has: title });
    await expect(line).toHaveCount(1);
    await expect(line.locator("span span").first()).toHaveText(STATUS);
  }
  // Postgres answered this very page.
  await expect(health.getByRole("listitem").filter({ hasText: "Postgres:" })).toContainText(
    "Reachable",
  );
});
