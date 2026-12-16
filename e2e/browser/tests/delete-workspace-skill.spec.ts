import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi } from "./support/gate5.js";

/**
 * KOBE-992: Delete (retire) a Workspace skill and restore it. The gate1 Owner (KAIJU_USER, a
 * Workspace admin of the active Workspace) saves a small team skill, deletes it from its row in
 * Workspace admin > Skills (the confirmation names its version), sees it under Recently deleted,
 * restores it (it comes back archived), then deletes it again. The finally block deletes it if a
 * step failed, so the install ends with the throwaway skill deleted (retired after 30 days). Spends
 * no model tokens. Run on gate1: `npx playwright test delete-workspace-skill`.
 */
const TEAM_KEY = "kaiju.lastTeamId";

/** Saves a one-file team skill from SKILL.md text; returns its id. */
async function saveTeamSkill(page: Page, name: string): Promise<string> {
  const res = await page.evaluate(
    async ({ name, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const r = await fetch("/v1/skills?scope=team", {
        method: "POST",
        headers: { "content-type": "text/markdown", ...(team ? { "x-kaiju-team": team } : {}) },
        body: `---\nname: ${name}\ndescription: A throwaway skill for the delete check.\n---\n# ${name}\nSay hello.\n`,
      });
      return { status: r.status, json: (await r.json()) as { skill?: { id: string } } };
    },
    { name, teamKey: TEAM_KEY },
  );
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.skill?.id as string;
}

test("Delete a Workspace skill, restore it, delete it again", async ({ page }) => {
  test.setTimeout(3 * 60_000);
  const name = `e2e-delete-${Date.now().toString(36)}`;
  await page.goto("/admin/team/skills");
  await expect(page.getByRole("heading", { level: 1, name: "Skills" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  const id = await saveTeamSkill(page, name);
  let deleted = false;
  try {
    await page.reload();
    await page.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: `Delete ${name}?` });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("1 version (0.1.0)");
    await expect(dialog).toContainText("restore it, archived, for 30 days");
    await dialog.getByRole("button", { name: "Delete skill" }).click();
    await expect(page.getByText(`Deleted ${name}.`, { exact: false })).toBeVisible();
    deleted = true;
    await expect(page.getByRole("link", { name, exact: true })).toBeHidden();

    const recent = page.getByRole("region", { name: "Recently deleted" });
    await recent.getByRole("button", { name: `Restore ${name}`, exact: true }).click();
    await expect(page.getByText(`Restored ${name}, archived`, { exact: false })).toBeVisible();
    deleted = false;
    const row = page
      .getByRole("row")
      .filter({ has: page.getByRole("link", { name, exact: true }) });
    await expect(row.getByText("Archived")).toBeVisible();
  } finally {
    if (!deleted) {
      const res = await pageApi(page, "DELETE", `/v1/skills/${id}`);
      expect([200, 404]).toContain(res.status);
    }
  }
});
