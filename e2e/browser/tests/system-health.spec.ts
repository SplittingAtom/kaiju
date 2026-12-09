import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-931 (System health SH-4 ac-5): Site console → System → System health against a real
 * install. The page loads, every card shows a status (text, not colour), and a test-only threshold
 * override forces a row to Problem: the row says so, links to the guide at its check, and the
 * Site home's "System health problems" card links to the page.
 *
 * Needs the chart value `systemHealth.testOverrides.enabled: true` (test installs only; without it
 * the override route answers 404 and the spec fails with that hint). The override tightens
 * `pg_connections` (any open connection is over the limit) for at most 10 minutes; the spec clears
 * it at the end, and it expires on its own if the run dies. `KAIJU_USER` must be the Owner or a
 * site Admin. No model tokens: `npx playwright test system-health`.
 */
const OVERRIDE_URL = "/v1/site/system-health/test-override";
const CHECK = "pg_connections";
const CARDS = ["Compute", "Storage", "Database", "Services", "Security"];
const STATUS = "(OK|Warning|Problem|Unknown)";
const POLL = { timeout: 90_000, intervals: [3_000, 5_000] };

async function call(
  page: Page,
  method: "PUT" | "DELETE",
  body?: unknown,
): Promise<{ status: number; text: string }> {
  return page.evaluate(
    async ({ url, method, body }) => {
      const res = await fetch(url, {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: res.status, text: await res.text() };
    },
    { url: OVERRIDE_URL, method, body },
  );
}

test("System health: cards with a status, and a forced Problem row that links to its guide", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto("/admin/site/health");
  await expect(page.getByRole("heading", { name: "System health", level: 1 })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(page.getByText(new RegExp(`^Overall: ${STATUS}$`))).toBeVisible();

  // Every card shows a status as text (its name says it, the card shows the word).
  const summary = page.getByRole("region", { name: "Summary" });
  await expect(summary.getByRole("listitem")).toHaveCount(CARDS.length);
  for (const card of CARDS) {
    const item = summary.getByRole("listitem", { name: new RegExp(`^${card}: ${STATUS}$`) });
    await expect(item).toBeVisible();
    await expect(item).toContainText(new RegExp(STATUS));
  }

  const set = await call(page, "PUT", {
    thresholds: { [CHECK]: { shareYellow: 0.0001, shareRed: 0.0001 } },
    minutes: 10,
  });
  expect(
    set.status,
    set.status === 404
      ? "Set systemHealth.testOverrides.enabled: true on this test install"
      : set.text,
  ).toBe(200);
  try {
    // The override re-runs the check at once; the page shows it on its next load.
    const row = page.locator(`tr[data-check="${CHECK}"]`);
    await expect(async () => {
      await page.reload();
      await expect(row).toHaveAttribute("data-status", "red", { timeout: 5_000 });
    }).toPass(POLL);
    await expect(row.getByText("Problem", { exact: true })).toBeVisible();
    await expect(page.getByText("Test threshold override in force")).toBeVisible();
    await expect(summary.getByRole("listitem", { name: "Database: Problem" })).toBeVisible();

    // The Site home's attention card counts it and opens the page (counts cached 15 s).
    await expect(async () => {
      await page.goto("/admin/site");
      const card = page
        .getByRole("region", { name: "Needs your attention" })
        .getByRole("listitem", { name: /^System health problems: \d+$/ });
      await expect(card).toBeVisible({ timeout: 5_000 });
      await expect(card.locator('a[href="/admin/site/health"]')).toBeVisible();
    }).toPass(POLL);

    // The row links to its guide section.
    await page.goto("/admin/site/health");
    const guide = row.getByRole("link", { name: "Guide: Database connections" });
    await expect(guide).toHaveAttribute("href", "/docs/admin/system-health#pg-connections");
    await guide.click();
    await expect(page).toHaveURL(/\/docs\/admin\/system-health#pg-connections$/);
    await expect(page.getByRole("heading", { name: "PG connections" })).toBeVisible();
  } finally {
    const cleared = await call(page, "DELETE");
    expect(cleared.status, cleared.text).toBe(200);
  }
});
