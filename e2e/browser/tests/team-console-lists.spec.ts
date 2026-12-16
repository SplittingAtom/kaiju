import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-998 (LP-B): list-first Team console screens. Each list's heading shows its count and a +
 * that opens the create form in a side panel; Escape closes it (nothing typed, so nothing to
 * discard) and focus goes back to the +; row actions are icon buttons with a tooltip. Read-only:
 * it opens and closes panels, never submits. `KAIJU_USER` must be a Workspace admin of its active
 * Workspace. Spends no tokens. Run on gate1: `npx playwright test team-console-lists`.
 */

const SCREENS = [
  {
    path: "/admin/team/invites",
    title: "Invitations",
    list: "Open invitations",
    add: "Invite to the team",
  },
  {
    path: "/admin/team/members",
    title: "Members and roles",
    list: "Members",
    add: "Invite to the team",
  },
  {
    path: "/admin/team/members",
    title: "Members and roles",
    list: "Memory stewards",
    add: "Make memory steward",
  },
  {
    path: "/admin/team/budgets",
    title: "Budgets",
    list: "Member budgets",
    add: "Set a member budget",
  },
  {
    path: "/admin/team/smart-starters",
    title: "Smart Starters",
    list: "Your pinned starters",
    add: "Pin a starter",
  },
] as const;

async function open(page: Page, path: string, title: string): Promise<void> {
  await page.goto(path);
  await expect(panelOf(page).getByRole("heading", { level: 1, name: title })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
}

for (const screen of SCREENS) {
  test(`${screen.title} › ${screen.list}: the list comes first and + opens the create panel`, async ({
    page,
  }) => {
    await open(page, screen.path, screen.title);
    const panel = panelOf(page);
    const name = new RegExp(`^${screen.list} \\(\\d+\\+?\\)$`);
    const heading = panel.getByRole("heading", { name });
    await expect(heading).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const add = panel
      .locator("section")
      // `has` is matched inside each section, so it must not start from the panel.
      .filter({ has: page.getByRole("heading", { name }) })
      .getByRole("button", { name: screen.add, exact: true })
      .first();
    await add.focus();
    await expect(page.getByRole("tooltip", { name: screen.add })).toBeVisible();
    test.skip(
      (await add.getAttribute("aria-disabled")) === "true",
      "The list is full on this install.",
    );
    await add.press("Enter");
    const side = page.getByRole("dialog", { name: screen.add });
    await expect(side).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(side).toBeHidden();
    await expect(add).toBeFocused();
  });
}
