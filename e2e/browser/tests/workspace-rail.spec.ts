import type { Locator, Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { expect, sectionHeader, test } from "./support/chat.js";
import { pageApi, railLayout } from "./support/gate5.js";

/**
 * KOBE-1129: the Workspace Rail's accordion. Projects, Shared Folders (KOBE-1204), My Files,
 * one section per placed app and Agent Notes open and close from their headers (a WAI-ARIA accordion: Enter or Space, Up, Down,
 * Home, End); several stay open and share the height, with a draggable divider; the layout is kept
 * per member per Workspace on the server and follows them to another browser; Mod+Shift+F opens
 * and focuses My Files; the collapsed strip has one icon per section; a phone keeps one section
 * open. Light, dark and phone screenshots are attached (the ledger's evidence). Spends no model
 * turn; leaves Projects and My Files open.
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

const rail = (page: Page) => page.locator('[data-shell-region="rail"]');

test("sections open together, resize, and are kept per member (WR-1..WR-3, WR-7)", async ({
  chat,
  page,
  context,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  // The layout is kept per member: start from the first visit's, whatever an earlier run left
  // (another section open, a divider moved to its limit).
  const reset = await pageApi(page, "PUT", "/v1/team/workspace-rail", {
    open: ["projects", "my-files"],
    sizes: {},
  });
  expect(reset.status).toBeLessThan(300);
  await chat.open();
  const projects = sectionHeader(page, "Projects");
  const myFiles = sectionHeader(page, "My Files");
  try {
    // WR-1: Projects first, then Shared Folders and My Files; Projects and My Files open (the spec's start, and the first visit).
    await expect(projects).toHaveAttribute("aria-expanded", "true");
    await expect(myFiles).toHaveAttribute("aria-expanded", "true");
    const order = await page
      .locator("[data-kaiju-section]:visible")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-kaiju-section")));
    expect(order.slice(0, 3)).toEqual(["projects", "shared-folders", "my-files"]);
    // Agent Notes (id `memory`) is the last section, below the apps (KOBE-1183).
    if (order.includes("memory")) expect(order.at(-1)).toBe("memory");
    for (const id of order.slice(3).filter((s) => s !== "memory")) expect(id).toMatch(/^app:/);
    // Each header controls its panel (aria-controls), a region named by the header.
    const panelId = await myFiles.getAttribute("aria-controls");
    await expect(page.locator(`#${panelId}`)).toHaveAttribute("role", "region");
    await shoot(page, "workspace-rail", rail(page));

    // WR-7: Down and Up move between headers; Enter toggles.
    await projects.focus();
    await page.keyboard.press("ArrowDown");
    await expect(sectionHeader(page, "Shared Folders")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(myFiles).toBeFocused();
    await page.keyboard.press("Home");
    await expect(projects).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(projects).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Space");
    await expect(projects).toHaveAttribute("aria-expanded", "true");

    // WR-2: the divider between two open sections gives one more room, saved.
    const divider = page.locator('[data-kaiju-section-divider="projects|my-files"]');
    await expect(divider).toBeVisible();
    const before = (await page.locator("#kaiju-rail-section-projects").boundingBox())?.height ?? 0;
    await divider.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect
      .poll(async () => (await page.locator("#kaiju-rail-section-projects").boundingBox())?.height)
      .toBeGreaterThan(before + 20);
    await expect
      .poll(async () => (await railLayout(page)).sizes["projects"] ?? 1)
      .toBeGreaterThan(1);

    // KOBE-1222: with the mouse the line goes as far as the pointer, both ways and again; the rail
    // stays full, also with one section open.
    const drag = async (dy: number): Promise<number> => {
      const from = await divider.boundingBox();
      if (!from) throw new Error("the divider is not on screen");
      const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + dy, { steps: 20 });
      await page.mouse.up();
      return Math.round(((await divider.boundingBox())?.y ?? 0) - from.y);
    };
    await divider.dblclick();
    for (const dy of [30, -50, 40]) expect(Math.abs((await drag(dy)) - dy)).toBeLessThanOrEqual(2);
    const emptyPx = () =>
      page.locator("[data-kaiju-accordion]").evaluate((rail) => {
        const used = [...rail.children].reduce((n, e) => n + e.getBoundingClientRect().height, 0);
        return Math.round(rail.getBoundingClientRect().height - used);
      });
    await projects.click();
    await expect.poll(emptyPx).toBeLessThanOrEqual(1);
    await projects.click();
    await expect(divider).toBeVisible();

    // WR-3: closed here, closed in another browser of the same member.
    await projects.click();
    await expect.poll(async () => (await railLayout(page)).open.includes("projects")).toBe(false);
    const browser = context.browser();
    if (!browser) throw new Error("no browser for a second context");
    const other = await browser.newContext({ storageState: await context.storageState() });
    const second = await other.newPage();
    await second.setViewportSize({ width: 1440, height: 900 });
    await second.goto("/");
    await expect(sectionHeader(second, "Projects")).toHaveAttribute("aria-expanded", "false", {
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(sectionHeader(second, "My Files")).toHaveAttribute("aria-expanded", "true");
    await other.close();

    // WR-7: Mod+Shift+F opens and focuses My Files (closed first).
    await myFiles.click();
    await expect(myFiles).toHaveAttribute("aria-expanded", "false");
    await chat.composer.focus();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(myFiles).toHaveAttribute("aria-expanded", "true");
    await expect(myFiles).toBeFocused();
  } finally {
    await chat.showBothPanels();
    await page.locator('[data-kaiju-section-divider="projects|my-files"]').dblclick();
  }
});

test("the collapsed strip has one icon per section; each opens its section (WR-8)", async ({
  chat,
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  const myFiles = sectionHeader(page, "My Files");
  try {
    await myFiles.click();
    await expect(myFiles).toHaveAttribute("aria-expanded", "false");
    await chat.railHeader.getByRole("button", { name: "Collapse the Workspace Rail" }).click();
    const strip = page.locator("[data-kaiju-strip-sections]");
    await expect(strip.getByRole("button", { name: "Show Projects" })).toBeVisible();
    await expect(strip.getByRole("button", { name: "Show Shared Folders" })).toBeVisible();
    await expect(strip.getByRole("button", { name: "Show My Files" })).toBeVisible();
    // The Workspace's initials carry its name and the member's role.
    await expect(
      page
        .getByRole("img", { name: /^Workspace: .+, Team admin$/ })
        .or(page.getByRole("button", { name: /^Workspace: .+, Team admin$/ })),
    ).toBeVisible();
    await shoot(page, "workspace-rail-strip", rail(page));
    await strip.getByRole("button", { name: "Show My Files" }).click();
    await expect(myFiles).toHaveAttribute("aria-expanded", "true");
    await expect(myFiles).toBeFocused();
  } finally {
    await chat.showBothPanels();
  }
});

test("a phone: the drawer keeps one section open at a time (WR-10)", async ({ chat, page }) => {
  await chat.open();
  await page.setViewportSize(PHONE);
  await page.getByRole("button", { name: "Show the Workspace Rail" }).click();
  const drawer = page.getByRole("dialog", { name: "Workspace Rail" });
  await expect(drawer).toBeVisible();
  const open = drawer.locator("[data-kaiju-section][data-open]");
  await expect(open).toHaveCount(1);
  await sectionHeader(page, "My Files").click();
  await expect(sectionHeader(page, "My Files")).toHaveAttribute("aria-expanded", "true");
  await expect(sectionHeader(page, "Projects")).toHaveAttribute("aria-expanded", "false");
  await expect(open).toHaveCount(1);
  await shoot(page, "workspace-rail-phone", drawer);
  await drawer.getByRole("button", { name: "Close the Workspace Rail" }).click();
  await expect(drawer).toHaveCount(0);
});
