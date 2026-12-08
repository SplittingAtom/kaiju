import type { Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";

/**
 * KOBE-917 (split conversations SC-B): New conversation in split from the title line's Split menu
 * opens a second pane, side by side at 1,280 px with the artifact column closed and stacked below
 * that; the member's switch is stored for the window band; below 820 px one pane is on screen with
 * a switch to the other; Close this pane leaves one. Screenshots of each layout land in
 * test-results/. It sends nothing (no model tokens) and puts the member's stored split back.
 */
async function prefs(
  page: Page,
  method: "GET" | "PUT",
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return page.evaluate(
    async ({ method, body }) => {
      const init: RequestInit =
        method === "PUT"
          ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : { method };
      const res = await fetch("/v1/me/preferences", init);
      return ((await res.json()) as { preferences: Record<string, unknown> }).preferences;
    },
    { method, body },
  );
}

test("split conversations: open, arrangement, stored switch, narrow switcher, close", async ({
  chat,
  page,
}, testInfo) => {
  await chat.open();
  const before = await prefs(page, "GET");
  await prefs(page, "PUT", { split_panes: {} });
  await page.reload();
  await expect(chat.composer).toBeVisible();
  const split = page.locator("[data-kaiju-split]");
  const first = page.locator('[data-kaiju-pane="primary"]');
  const second = page.locator('[data-kaiju-pane="secondary"]');
  const splitMenu = async (pane: typeof first, item: string) => {
    await pane.getByRole("button", { name: "Split", exact: true }).click();
    await page.getByRole("menu", { name: "Split" }).getByRole("menuitem", { name: item }).click();
  };
  try {
    await expect(split).toHaveAttribute("data-kaiju-split", "single");
    await splitMenu(first, "New conversation in split");
    await expect(second).toBeVisible();
    // The cursor goes to the new pane's message box.
    await expect(second.getByRole("textbox", { name: "Message", exact: true })).toBeFocused();
    await expect(second).toHaveAttribute("data-kaiju-pane-focused", "");
    // 1,280 px with the artifact column closed: side by side.
    await expect(split).toHaveAttribute("data-kaiju-split", "side_by_side");
    const divider = page.getByRole("separator", { name: "Resize the two conversations" });
    await expect(divider).toHaveAttribute("aria-orientation", "vertical");
    await page.screenshot({ path: testInfo.outputPath("split-side-by-side.png") });

    // The member's switch is stored for the wide band.
    await splitMenu(first, "Stacked");
    await expect(split).toHaveAttribute("data-kaiju-split", "stacked");
    await expect
      .poll(async () => (await prefs(page, "GET"))["split_panes"])
      .toEqual({ wide: { arrangement: "stacked" } });
    await page.screenshot({ path: testInfo.outputPath("split-stacked.png") });
    await splitMenu(first, "Side by side");
    await expect(split).toHaveAttribute("data-kaiju-split", "side_by_side");

    // The member's switch is per window band: the wide band (1,100 px and up) keeps it below
    // 1,280 px too; the medium band (820 to 1,100 px), with nothing stored, is stacked.
    await page.setViewportSize({ width: 1200, height: 800 });
    await expect(split).toHaveAttribute("data-kaiju-split", "side_by_side");
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(split).toHaveAttribute("data-kaiju-split", "stacked");

    // Below 820 px: one pane on screen and a switch to the other.
    await page.setViewportSize({ width: 800, height: 800 });
    await expect(split).toHaveAttribute("data-kaiju-split", "switcher");
    await expect(divider).toHaveCount(0);
    const shown = page.locator("[data-kaiju-split-pane]:not([hidden]) [data-kaiju-pane]");
    await expect(shown).toHaveCount(1);
    const was = await shown.getAttribute("data-kaiju-pane");
    await shown.getByRole("button", { name: /^Show the other conversation/ }).click();
    await expect(shown).not.toHaveAttribute("data-kaiju-pane", was ?? "");
    await page.screenshot({ path: testInfo.outputPath("split-switcher.png") });
    await page.setViewportSize({ width: 1280, height: 800 });

    // Close this pane: one conversation again.
    await second.getByRole("button", { name: "Close this pane" }).click();
    await expect(second).toHaveCount(0);
    await expect(split).toHaveAttribute("data-kaiju-split", "single");
  } finally {
    await prefs(page, "PUT", { split_panes: before["split_panes"] ?? {} });
  }
});

/**
 * KOBE-918 (SC-C): a pane collapses to a strip on the column's right edge and the other takes the
 * column; the strip opens it again. Both collapsed needs something in the artifact column, which
 * the unit tests cover (`split-collapse.test.tsx`). Sends nothing; puts the stored choices back.
 */
test("split conversations: a pane collapses to a strip and opens again", async ({
  chat,
  page,
}, testInfo) => {
  await chat.open();
  const before = await prefs(page, "GET");
  await prefs(page, "PUT", { split_panes: {}, collapsed_columns: {} });
  await page.reload();
  await expect(chat.composer).toBeVisible();
  const split = page.locator("[data-kaiju-split]");
  const first = page.locator('[data-kaiju-pane="primary"]');
  const second = page.locator('[data-kaiju-pane="secondary"]');
  try {
    await first.getByRole("button", { name: "Split", exact: true }).click();
    await page
      .getByRole("menu", { name: "Split" })
      .getByRole("menuitem", { name: "New conversation in split" })
      .click();
    await expect(second).toBeVisible();
    await second.getByRole("button", { name: "Collapse this conversation" }).click();
    await expect(split).toHaveAttribute("data-kaiju-split-collapsed", "secondary");
    const strip = second.getByRole("button", { name: "New conversation collapsed" });
    await expect(strip).toBeFocused();
    await expect(first.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await expect
      .poll(async () => (await prefs(page, "GET"))["collapsed_columns"])
      .toEqual({ wide: { conversation: false, pane: "secondary" } });
    await page.screenshot({ path: testInfo.outputPath("split-one-collapsed.png") });
    await strip.click();
    await expect(split).not.toHaveAttribute("data-kaiju-split-collapsed", /.+/);
    await expect(second.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await second.getByRole("button", { name: "Close this pane" }).click();
    await expect(second).toHaveCount(0);
  } finally {
    await prefs(page, "PUT", {
      split_panes: before["split_panes"] ?? {},
      collapsed_columns: before["collapsed_columns"] ?? {},
    });
  }
});

/**
 * KOBE-919 (SC-D): the split's keys. Mod+Alt+1 and 2 put the cursor in each pane's message box,
 * Mod+Alt+. collapses the focused pane and opens it again, Mod+Alt+X closes it; the sheet lists
 * them. Sends nothing; puts the stored choices back.
 */
test("split conversations: keys move between, collapse and close the panes", async ({
  chat,
  page,
}) => {
  await chat.open();
  const before = await prefs(page, "GET");
  await prefs(page, "PUT", { split_panes: {}, collapsed_columns: {} });
  await page.reload();
  await expect(chat.composer).toBeVisible();
  const split = page.locator("[data-kaiju-split]");
  const first = page.locator('[data-kaiju-pane="primary"]');
  const second = page.locator('[data-kaiju-pane="secondary"]');
  const box = (pane: typeof first) => pane.getByRole("textbox", { name: "Message", exact: true });
  try {
    await first.getByRole("button", { name: "Split", exact: true }).click();
    await page
      .getByRole("menu", { name: "Split" })
      .getByRole("menuitem", { name: "New conversation in split" })
      .click();
    await expect(box(second)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Alt+Digit1");
    await expect(box(first)).toBeFocused();
    await expect(first).toHaveAttribute("data-kaiju-pane-focused", "");
    await page.keyboard.press("ControlOrMeta+Alt+Digit2");
    await expect(box(second)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Alt+Period");
    await expect(split).toHaveAttribute("data-kaiju-split-collapsed", "secondary");
    await page.keyboard.press("ControlOrMeta+Alt+Period");
    await expect(split).not.toHaveAttribute("data-kaiju-split-collapsed", /.+/);
    await box(second).click();
    await page.keyboard.press("ControlOrMeta+Alt+KeyX");
    await expect(second).toHaveCount(0);
    await expect(split).toHaveAttribute("data-kaiju-split", "single");
    // The sheet's Two conversations section.
    // `?` only opens the sheet outside a text box.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("?");
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(sheet.getByRole("list", { name: "Two conversations shortcuts" })).toBeVisible();
    await page.keyboard.press("Escape");
  } finally {
    await prefs(page, "PUT", {
      split_panes: before["split_panes"] ?? {},
      collapsed_columns: before["collapsed_columns"] ?? {},
    });
  }
});
