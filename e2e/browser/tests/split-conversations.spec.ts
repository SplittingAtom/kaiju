import type { Page } from "@playwright/test";
import { expect, filesSection, test } from "./support/chat.js";

/**
 * KOBE-917 (split conversations SC-B): New conversation in split from the title line's Split menu
 * opens a second pane, side by side at 1,280 px with the canvas closed and stacked below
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
    // 1,280 px with the canvas closed: side by side.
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
 * column; the strip opens it again. Both collapsed needs something in the canvas, which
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

const TEAM_KEY = "kaiju.lastTeamId";

/** Uploads (POST) or deletes a workspace file through the chat's own API, from the page. */
async function workspaceFile(page: Page, method: "POST" | "DELETE", path: string) {
  return page.evaluate(
    async ({ method, path, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const headers: Record<string, string> = team ? { "x-kaiju-team": team } : {};
      if (method === "DELETE") {
        const q = encodeURIComponent(path);
        return (await fetch(`/v1/workspace/files?path=${q}`, { method, headers })).status;
      }
      const slash = path.lastIndexOf("/");
      const form = new FormData();
      form.set("path", path.slice(0, slash));
      form.set("file", new File(["# split\n"], path.slice(slash + 1), { type: "text/plain" }));
      return (await fetch("/v1/workspace/files", { method, headers, body: form })).status;
    },
    { method, path, teamKey: TEAM_KEY },
  );
}

/**
 * KOBE-947: the canvas lists the tabs of the conversations on screen. A file opened from
 * the Files panel goes to the conversation last worked in; New conversation in split starts with
 * no tabs and no Viewing chip while the first one's file stays in the column; collapsing the first
 * leaves the column empty, opening it brings the tab back. Sends nothing (no model tokens);
 * deletes its file and puts the stored choices back.
 */
test("split conversations: the canvas follows the conversations on screen", async ({
  chat,
  page,
}) => {
  const dir = `kobe-947-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const path = `${dir}/split.md`;
  await chat.open();
  const before = await prefs(page, "GET");
  await prefs(page, "PUT", { split_panes: {}, collapsed_columns: {} });
  await page.reload();
  await expect(chat.composer).toBeVisible();
  expect(await workspaceFile(page, "POST", path)).toBe(201);
  const split = page.locator("[data-kaiju-split]");
  const first = page.locator('[data-kaiju-pane="primary"]');
  const second = page.locator('[data-kaiju-pane="secondary"]');
  const tabs = page.getByRole("tablist", { name: "Open artifacts" }).getByRole("tab");
  const viewing = (pane: typeof first) => pane.getByText("Viewing split.md");
  try {
    const files = filesSection(page);
    await files.getByRole("button", { name: "Refresh files" }).click();
    const tree = files.getByRole("tree", { name: "My files" });
    await tree.getByRole("treeitem", { name: dir, exact: true }).click();
    await tree.locator(`[role="treeitem"][data-path="${path}"]`).click();
    await expect(tabs).toHaveText(["split.md"]);
    await expect(viewing(first)).toBeVisible();

    await first.getByRole("button", { name: "Split", exact: true }).click();
    await page
      .getByRole("menu", { name: "Split" })
      .getByRole("menuitem", { name: "New conversation in split" })
      .click();
    await expect(second).toBeVisible();
    // The first conversation's file stays in the column; the new one does not view it.
    await expect(tabs).toHaveText(["split.md"]);
    // KOBE-1132: still one card, selected (in front) with its close icon.
    await expect(
      page.locator("[data-kaiju-tab-card][data-selected]").filter({ hasText: "split.md" }),
    ).toHaveCount(1);
    await expect(viewing(first)).toBeVisible();
    await expect(viewing(second)).toHaveCount(0);

    // One collapsed: only the other's tabs (none here), then both again.
    await first.getByRole("button", { name: "Collapse this conversation" }).click();
    await expect(split).toHaveAttribute("data-kaiju-split-collapsed", "primary");
    await expect(tabs).toHaveCount(0);
    await first.locator("[data-conversation-strip] button").first().click();
    await expect(split).not.toHaveAttribute("data-kaiju-split-collapsed", /.+/);
    await expect(tabs).toHaveText(["split.md"]);

    await second.getByRole("button", { name: "Close this pane" }).click();
    await expect(second).toHaveCount(0);
    await expect(tabs).toHaveText(["split.md"]);
  } finally {
    await workspaceFile(page, "DELETE", dir);
    await prefs(page, "PUT", {
      split_panes: before["split_panes"] ?? {},
      collapsed_columns: before["collapsed_columns"] ?? {},
    });
  }
});

type Box = { x: number; y: number; width: number; height: number };

test("split conversations: the drop band keeps to the panel's margin and follows a resize; closing the first pane keeps the second's draft", async ({
  chat,
  page,
}) => {
  await chat.open();
  const before = await prefs(page, "GET");
  await prefs(page, "PUT", { split_panes: {} });
  // Under 1,280 px with nothing stored the column is stacked: the band is its lower margin.
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.reload();
  await expect(chat.composer).toBeVisible();
  const first = page.locator('[data-kaiju-pane="primary"]');
  const second = page.locator('[data-kaiju-pane="secondary"]');
  const band = page.locator("[data-kaiju-split-band]");
  const drag = (type: "dragstart" | "dragend") =>
    page.evaluate((type) => {
      const data = new DataTransfer();
      data.setData("application/x-kaiju-thread", "00000000-0000-4000-8000-000000000000");
      document.dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true }));
    }, type);
  const boxes = async () => {
    const panel = await page.locator("[data-kaiju-panel='threads']").boundingBox();
    const column = await page.locator("#kaiju-chat-main").boundingBox();
    const shown = await band.boundingBox();
    if (!panel || !column || !shown) throw new Error("no panel, column or band");
    return { panel, column, shown };
  };
  // The band sits below the panel, but keeps at least 40 px (MIN_BAND_PX in split-layout.tsx)
  // when the panel reaches the column's foot, as it does with many threads.
  const bandTop = (b: { panel: Box; column: Box }) =>
    Math.min(
      Math.floor(b.panel.y + b.panel.height),
      Math.floor(b.column.y + b.column.height) - 40,
    ) - 1;
  try {
    // KOBE-940 ac-1: the band covers the margin below the panel, not the panel's rows.
    await chat.openThreads();
    await drag("dragstart");
    await expect(band).toBeVisible();
    let { panel, column, shown } = await boxes();
    expect(shown.y).toBeGreaterThanOrEqual(bandTop({ panel, column }));
    expect(Math.round(shown.width)).toBe(Math.round(column.width));
    // The window narrows mid-drag: the band follows the column.
    await page.setViewportSize({ width: 1000, height: 700 });
    // Both sides read together on each poll.
    await expect
      .poll(async () => {
        const now = await boxes();
        return Math.round(now.shown.width) - Math.round(now.column.width);
      })
      .toBe(0);
    ({ panel, shown } = await boxes());
    expect(shown.y).toBeGreaterThanOrEqual(bandTop(await boxes()));
    await drag("dragend");
    await expect(band).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Threads" })).toHaveCount(0);

    // ac-2: a new conversation in the second pane keeps its draft when the first closes.
    await first.getByRole("button", { name: "Split", exact: true }).click();
    await page
      .getByRole("menu", { name: "Split" })
      .getByRole("menuitem", { name: "New conversation in split" })
      .click();
    const box = second.getByRole("textbox", { name: "Message", exact: true });
    await expect(box).toBeFocused();
    await box.fill("a draft worth keeping");
    await first.getByRole("button", { name: "Close this pane" }).click();
    await expect(second).toHaveCount(0);
    await expect(first.getByRole("textbox", { name: "Message", exact: true })).toHaveValue(
      "a draft worth keeping",
    );
    await first.getByRole("textbox", { name: "Message", exact: true }).fill("");
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
    await prefs(page, "PUT", { split_panes: before["split_panes"] ?? {} });
  }
});
