import type { Locator, Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { expect, test, filesSection } from "./support/chat.js";

/**
 * KOBE-419, KOBE-1129 (WR-5, WR-6): the Workspace Rail's top line. The Workspace switcher (moved
 * from the bar) with the role icon, New conversation, Threads, Team console for team admins (moved
 * from the bar), then collapse; the Files panel toggle went with the accordion. Light, dark and
 * phone screenshots are attached to the report (the ledger's evidence). Spends no model turn.
 */
const PHONE = { width: 390, height: 844 } as const;

async function shoot(page: Page, name: string, target: Locator): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    await test.info().attach(`${name}-${theme}.png`, {
      body: await target.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  }
  await page.evaluate(() => delete document.documentElement.dataset.theme);
}

test("the top line: Workspace and role icon, Threads, Team console (admins), collapse (WR-5, WR-6)", async ({
  chat,
  page,
}) => {
  await chat.open();
  const line = chat.railHeader;
  const bar = page.locator('[data-bar-row="1"]');
  // Its name carries the overall activity when there is any ("Threads panel, a conversation has
  // new activity"): another spec's thread may still be unread.
  await expect(line.getByRole("button", { name: /^Threads panel(, .+)?$/ })).toBeVisible();
  // WR-6: no Files panel toggle any more.
  await expect(line.getByRole("button", { name: /^(Files panel|Files and apps)$/ })).toHaveCount(0);
  await expect(line.getByRole("button", { name: "Collapse the Workspace Rail" })).toBeVisible();
  // WR-5: the role is an icon named by the role (the gate1 owner is the team's admin).
  await expect(line.getByRole("img", { name: "Your role: Team admin" })).toBeVisible();
  await expect(line.getByText("· Team admin")).toHaveCount(0);
  // The selector (a menu with several teams, the name with one) is here, not in the bar.
  await expect(
    line.getByRole("navigation", { name: "Workspace" }).or(line.getByRole("heading", { level: 2 })),
  ).toBeVisible();
  await expect(bar.getByRole("navigation", { name: "Workspace" })).toHaveCount(0);
  // Team console is never in the bar any more; a team admin has it on the line.
  await expect(bar.getByRole("link", { name: "Team console" })).toHaveCount(0);
  // The gate1 owner is the team's admin: the link is on the line.
  await expect(line.getByRole("link", { name: "Team console" })).toHaveAttribute(
    "href",
    "/admin/team",
  );
  // One line: every control on it shares a centre. Only the ones on screen (KOBE-457); the
  // selector's list opens in a popover outside the line (KOBE-538).
  const ys = await line.evaluate((el) =>
    [...el.querySelectorAll<HTMLElement>("button, a, summary")]
      .filter((c) => c.checkVisibility())
      .map((c) => {
        const r = c.getBoundingClientRect();
        return Math.round(r.top + r.height / 2);
      }),
  );
  expect(ys.length).toBeGreaterThanOrEqual(4);
  expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(4);
  await shoot(page, "rail-header", page.locator('[data-shell-region="rail"]'));
  // KOBE-452: it opens the console as a panel over the workspace; Close returns focus to it.
  const teamConsole = line.getByRole("link", { name: "Team console" });
  await teamConsole.click();
  const panel = page.getByRole("dialog", { name: "Team console" });
  await expect(panel).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await panel.getByRole("button", { name: "Close Team console" }).click();
  await expect(panel).toHaveCount(0);
  await expect(teamConsole).toBeFocused();
});

/** The rail line's team selector trigger (several teams): the active team's name and role. */
function teamTrigger(line: Locator): Locator {
  return line.getByRole("navigation", { name: "Workspace" }).getByRole("button");
}

/** The active team's name: the trigger's title (its text also carries the role). */
async function activeTeam(line: Locator): Promise<string> {
  return (await teamTrigger(line).getAttribute("title")) ?? "";
}

/** A team button's name in the list: its text before the role label (`<small>`). */
async function teamName(button: Locator): Promise<string> {
  return button.evaluate((el) => (el.firstChild?.textContent ?? "").trim());
}

/** Opens the selector and picks the team named `name`, waiting for the reload under it. */
async function switchTeam(page: Page, line: Locator, name: string): Promise<void> {
  await teamTrigger(line).click();
  const list = page.getByRole("list", { name: "Your workspaces" });
  await expect(list).toBeVisible();
  const buttons = list.getByRole("button");
  let target: Locator | undefined;
  for (const b of await buttons.all()) {
    if ((await teamName(b)) === name) target = b;
  }
  if (!target) throw new Error(`no team named ${name} in the list`);
  await Promise.all([page.waitForEvent("load", { timeout: SHELL_TIMEOUT_MS }), target.click()]);
  await expect(teamTrigger(line)).toHaveAttribute("title", name, { timeout: SHELL_TIMEOUT_MS });
}

test("switching teams from the top line (KOBE-538)", async ({ chat, page }) => {
  await chat.open();
  const line = chat.railHeader;
  const nav = line.getByRole("navigation", { name: "Workspace" });
  const heading = line.getByRole("heading", { level: 2 });
  await expect(nav.or(heading)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  if ((await nav.count()) === 0) {
    // One team: no switcher, the plain name with all of it as the tooltip.
    await expect(heading).toBeVisible();
    const name = ((await heading.textContent()) ?? "").trim();
    expect(name).not.toBe("");
    await expect(heading).toHaveAttribute("title", name);
    return;
  }
  const trigger = teamTrigger(line);
  const original = await activeTeam(line);
  expect(original).not.toBe("");
  try {
    // The list opens outside the clipped slot, every team visible; the active one disabled.
    await trigger.click();
    const list = page.getByRole("list", { name: "Your workspaces" });
    await expect(list).toBeVisible();
    const buttons = await list.getByRole("button").all();
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    let target = "";
    for (const b of buttons) {
      await expect(b).toBeVisible();
      const name = await teamName(b);
      if (name === original) await expect(b).toBeDisabled();
      else if (target === "" && (await b.isEnabled())) target = name;
    }
    expect(target).not.toBe("");
    await shoot(page, "rail-team-menu", page.locator('[data-shell-region="rail"]'));
    // Escape closes it and returns focus to the name.
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await switchTeam(page, line, target);
    expect(await activeTeam(line)).not.toBe(original);
  } finally {
    if ((await activeTeam(line)) !== original) await switchTeam(page, line, original);
  }
});

test("Threads opens its panel; the collapsed strip keeps New and Threads (KOBE-453)", async ({
  chat,
  page,
}) => {
  await chat.open();
  const line = chat.railHeader;
  const newThread = line.getByRole("button", { name: "New conversation", exact: true });
  const threadsButton = line.getByRole("button", { name: /^Threads panel/ });
  // New conversation sits immediately left of Threads.
  const newBox = await newThread.boundingBox();
  const threadsBox = await threadsButton.boundingBox();
  expect(newBox && threadsBox && threadsBox.x - (newBox.x + newBox.width)).toBeLessThan(12);
  await expect(page.getByRole("region", { name: "Threads" })).toHaveCount(0);
  try {
    await threadsButton.click();
    await expect(chat.threadsPanel).toBeVisible();
    expect(new URL(page.url()).pathname).toBe("/threads");
    await page.keyboard.press("Escape");
    await expect(chat.threadsPanel).toBeHidden();
    await expect(threadsButton).toBeFocused();

    // The collapsed rail keeps New conversation and Threads; Threads opens the panel.
    await chat.composer.press("ControlOrMeta+b");
    await expect(filesSection(page)).toBeHidden();
    await page.getByRole("button", { name: /^Show threads/ }).click();
    await expect(chat.threadsPanel).toBeVisible();
    await chat.closeThreads();
    await chat.composer.press("ControlOrMeta+b");
    await expect(filesSection(page)).toBeVisible();
  } finally {
    await chat.showBothPanels();
  }
});

test("a phone: the drawer is headed by the team selector (ac-2)", async ({ chat, page }) => {
  await page.setViewportSize(PHONE);
  await chat.open();
  // The bar stays one 56 px row with the team's name beside the drawer button (review S4).
  const row = page.locator('[data-bar-row="1"]');
  await expect(row.locator("[data-bar-team]")).toBeVisible();
  expect((await row.boundingBox())?.height ?? 0).toBeLessThanOrEqual(60);
  await page.setViewportSize({ width: 320, height: 640 });
  expect((await row.boundingBox())?.height ?? 0).toBeLessThanOrEqual(60);
  await page.setViewportSize(PHONE);
  await page.getByRole("button", { name: "Show the Workspace Rail" }).click();
  const drawer = page.getByRole("dialog", { name: "Workspace Rail" });
  await expect(drawer).toBeVisible();
  const line = drawer.locator("[data-rail-header]");
  await expect(
    line.getByRole("navigation", { name: "Workspace" }).or(line.getByRole("heading", { level: 2 })),
  ).toBeVisible();
  await expect(line.getByRole("button", { name: "Close the Workspace Rail" })).toBeVisible();
  await shoot(page, "rail-header-phone", drawer);
});
