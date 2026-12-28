import type { Locator, Page } from "@playwright/test";
import { expect, filesSection, test } from "./support/chat.js";

/**
 * KOBE-1132 (CT-1..CT-6): the canvas's tabs as overlapping cards. Opens five files from the Files
 * panel, then checks the selected card is in front, ~2px taller and bold; the close icon shows on
 * the selected card and on hover only; an unsaved file's tab is named "unsaved" and shows a dot;
 * the tab menu's Close others, Close to the right and Copy path; Shift+F10 opens it; a narrow
 * window scrolls the row with "… N more". Screenshots in light, dark and at phone width land in
 * test-results/ (the ledger's before/after). Sends nothing (no model tokens); deletes its files.
 */
const TEAM_KEY = "kaiju.lastTeamId";
const THEME_COOKIE = "kaiju-theme";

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
      form.set("file", new File(["# tabs\n"], path.slice(slash + 1), { type: "text/plain" }));
      return (await fetch("/v1/workspace/files", { method, headers, body: form })).status;
    },
    { method, path, teamKey: TEAM_KEY },
  );
}

const NAMES = ["alpha.md", "beta.py", "gamma.csv", "delta.html", "epsilon.json"];

const card = (tab: Locator) => tab.locator("xpath=ancestor::*[@data-kaiju-tab-card][1]");

test("canvas tabs: cards, close, unsaved dot, tab menu, overflow and screenshots (KOBE-1132)", async ({
  chat,
  page,
  context,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error("KAIJU_BASE_URL is required");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  await chat.open();
  const dir = `kobe-1132-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  for (const name of NAMES) expect(await workspaceFile(page, "POST", `${dir}/${name}`)).toBe(201);
  const strip = page.getByRole("tablist", { name: "Open artifacts" });
  const tabs = strip.getByRole("tab");
  try {
    const files = filesSection(page);
    await files.getByRole("button", { name: "Refresh files" }).click();
    const tree = files.getByRole("tree", { name: "My files" });
    await tree.getByRole("treeitem", { name: dir, exact: true }).click();
    for (const name of NAMES) {
      await tree.locator(`[role="treeitem"][data-path="${dir}/${name}"]`).click();
    }
    await expect(tabs).toHaveText(NAMES);
    const last = strip.getByRole("tab", { name: "epsilon.json", selected: true });
    await expect(last).toBeVisible();

    // CT-1: the selected card is in front, ~2px taller and bold.
    const selected = card(last);
    const other = card(strip.getByRole("tab", { name: "alpha.md" }));
    const [hs, ho] = [await selected.boundingBox(), await other.boundingBox()];
    expect(hs && ho && Math.round(hs.height - ho.height)).toBe(2);
    expect(await last.evaluate((el) => getComputedStyle(el).fontWeight)).toBe("600");
    const z = (l: Locator) => l.evaluate((el) => Number(getComputedStyle(el).zIndex));
    expect(await z(selected)).toBeGreaterThan(await z(other));
    // CT-3: the kind icon before the title; the full path in the tooltip.
    await expect(selected.locator('[data-tab-kind="code"]')).toHaveCount(1);
    await last.hover();
    await expect(page.getByRole("tooltip")).toHaveText(`${dir}/epsilon.json`);

    // CT-4: close on the selected card always, on another only on hover.
    const closeOf = (name: string) => page.getByRole("button", { name: `Close ${name}` });
    await page.mouse.move(0, 0);
    await expect(closeOf("epsilon.json")).toHaveCSS("opacity", "1");
    await expect(closeOf("alpha.md")).toHaveCSS("opacity", "0");
    await other.hover();
    await expect(closeOf("alpha.md")).toHaveCSS("opacity", "1");
    await page.mouse.move(0, 0);
    await page.screenshot({ path: testInfo.outputPath("canvas-tabs-light.png") });

    // CT-6: Shift+F10 opens the tab menu; Copy path, then Close to the right.
    await last.focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Copy path" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Copied the path of epsilon.json." }),
    ).toHaveCount(1);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/epsilon\.json$/);
    await strip.getByRole("tab", { name: "gamma.csv" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close to the right" }).click();
    await expect(tabs).toHaveText(["alpha.md", "beta.py", "gamma.csv"]);
    await expect(strip.getByRole("tab", { name: "gamma.csv", selected: true })).toBeFocused();
    // Middle-click closes.
    await strip.getByRole("tab", { name: "beta.py" }).click({ button: "middle" });
    await expect(tabs).toHaveText(["alpha.md", "gamma.csv"]);

    // CT-4: unsaved changes show a dot and the name says "unsaved"; closing asks first.
    await strip.getByRole("tab", { name: "alpha.md" }).click();
    const panel = page.getByRole("tabpanel");
    await panel.getByRole("button", { name: "Raw", exact: true }).click();
    await page.getByLabel("Edit alpha.md").click();
    await page.keyboard.type("draft ");
    const dirty = strip.getByRole("tab", { name: "alpha.md, unsaved" });
    await expect(dirty).toBeVisible();
    await expect(card(dirty).locator("[data-unsaved-dot]")).toBeVisible();
    page.once("dialog", (dialog) => void dialog.dismiss());
    await strip.getByRole("tab", { name: "gamma.csv" }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close others" }).click();
    await expect(tabs).toHaveText(["alpha.md", "gamma.csv"]);
    page.once("dialog", (dialog) => void dialog.accept());
    await closeOf("alpha.md").click();
    await expect(tabs).toHaveText(["gamma.csv"]);

    // CT-2: at a narrow canvas, the row scrolls and "… N more" lists every tab.
    for (const name of NAMES.filter((n) => n !== "gamma.csv")) {
      await tree.locator(`[role="treeitem"][data-path="${dir}/${name}"]`).click();
    }
    await page.setViewportSize({ width: 900, height: 800 });
    const more = page.getByRole("button", { name: /^… \d+ more tabs$/ });
    await expect(more).toBeVisible();
    await more.click();
    const menu = page.getByRole("menu", { name: "All open tabs" });
    await expect(menu.getByRole("menuitemradio")).toHaveCount(NAMES.length);
    await menu.getByRole("menuitemradio", { name: "gamma.csv" }).click();
    await expect(strip.getByRole("tab", { name: "gamma.csv", selected: true })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("canvas-tabs-overflow.png") });

    // Dark, and phone width (the sheet).
    await context.addCookies([{ name: THEME_COOKIE, value: "dark", url: baseURL }]);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    // A new chat has no thread, so its tabs last for the page only (CE6 keeps them per thread):
    // reopen one after the reload.
    const darkTree = filesSection(page).getByRole("tree", { name: "My files" });
    const fileRow = darkTree.locator(`[role="treeitem"][data-path="${dir}/alpha.md"]`);
    const dirRow = darkTree.getByRole("treeitem", { name: dir, exact: true });
    await expect(dirRow).toBeVisible();
    if ((await dirRow.getAttribute("aria-expanded")) !== "true") await dirRow.click();
    await fileRow.click();
    await expect(tabs.first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("canvas-tabs-dark.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: testInfo.outputPath("canvas-tabs-phone.png") });
  } finally {
    await context.clearCookies({ name: THEME_COOKIE });
    await workspaceFile(page, "DELETE", dir);
  }
});
