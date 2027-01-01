import { expect, test } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-1190: a Site admin (KAIJU_USER) opens Skills Repos and sees the Site Skills Repo with its
 * address, the last check and Check now. Changes nothing: no check is asked for, no host is
 * allowed and no skill is updated. Run on gate1: `npx playwright test skill-repos`.
 */
test("the Site Skills Repo and its last check", async ({ page }) => {
  await page.goto("/admin/site/skill-repos");
  const main = panelOf(page);
  await expect(main.getByRole("heading", { level: 1, name: "Skills Repos" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(main.getByRole("heading", { level: 2, name: "Site Skills Repo" })).toBeVisible();
  await expect(main.getByText(/^Last check:/)).toBeVisible();
  await expect(main.getByRole("button", { name: /^Check/ }).first()).toBeVisible();
  await expect(main.getByLabel(/^Address \(https\)/)).toHaveValue(/^https:\/\/.+\.git$/);
  await expect(main.getByRole("button", { name: "Save" })).toBeDisabled();
});
