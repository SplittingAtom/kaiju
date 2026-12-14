import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-997 (LP-A): list-first Site console screens. Each list's heading shows its count and a +
 * that opens the create form in a side panel; Escape closes it (nothing typed, so nothing to
 * discard) and focus goes back to the +; row actions are icon buttons with a tooltip. Read-only:
 * it opens and closes panels, never submits. `KAIJU_USER` must be the Site Owner. Spends no
 * tokens. Run on gate1: `npx playwright test site-console-lists`.
 */

const SCREENS = [
  {
    path: "/admin/site/invites",
    title: "Invitations",
    list: "Open invitations",
    add: "Invite someone",
  },
  { path: "/admin/site/teams", title: "Teams", list: "Teams", add: "Create a team" },
  { path: "/admin/site/roles", title: "Site roles", list: "Owner and Admins", add: "Grant Admin" },
  {
    path: "/admin/site/egress",
    title: "Egress ceiling",
    list: "Custom domains",
    add: "Add a domain",
  },
  {
    path: "/admin/site/skill-blocklist",
    title: "Skill blocklist",
    list: "Blocked skill hashes",
    add: "Block a hash",
  },
  {
    path: "/admin/site/skill-tags",
    title: "Skill tags",
    list: "Topic tags",
    add: "Add a topic tag",
  },
] as const;

async function open(page: Page, path: string, title: string): Promise<void> {
  await page.goto(path);
  await expect(panelOf(page).getByRole("heading", { level: 1, name: title })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
}

for (const screen of SCREENS) {
  test(`${screen.title}: the list comes first and + opens the create panel`, async ({ page }) => {
    await open(page, screen.path, screen.title);
    const panel = panelOf(page);
    const heading = panel.getByRole("heading", {
      name: new RegExp(`^${screen.list} \\(\\d+\\+?\\)$`),
    });
    await expect(heading).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const add = panel.getByRole("button", { name: screen.add, exact: true }).first();
    await add.focus();
    await expect(page.getByRole("tooltip", { name: screen.add })).toBeVisible();
    await add.press("Enter");
    const side = page.getByRole("dialog", { name: screen.add });
    await expect(side).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(side).toBeHidden();
    await expect(add).toBeFocused();
  });
}

test("Teams: a team's name opens its details and members", async ({ page }) => {
  await open(page, "/admin/site/teams", "Teams");
  const table = panelOf(page).getByRole("table").first();
  const name = table.getByRole("rowheader").first().getByRole("button");
  const teamName = (await name.textContent())?.trim() ?? "";
  test.skip(teamName === "", "No team on this install.");
  await name.click();
  const details = page.getByRole("dialog", { name: teamName });
  await expect(details.getByRole("table", { name: `Members of ${teamName}` })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(details.getByRole("button", { name: "Rename" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(name).toBeFocused();
});
