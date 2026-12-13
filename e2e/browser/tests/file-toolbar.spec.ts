import type { Locator, Page } from "@playwright/test";
import { expect, filesSection, test } from "./support/chat.js";

/**
 * KOBE-970: every open file has one toolbar row under its tab. An HTML page's preview tools
 * (width and zoom dropdowns, Reload, Pick) join the editor's row; a Markdown file has only the
 * file and view tools. The row stays one line high at any column width (less-used tools fold
 * into More), and is one Tab stop with arrow keys between its buttons. Uploads into
 * `kobe-970-*\/` and deletes the folder at the end. No model turn.
 */
const TEAM_KEY = "kaiju.lastTeamId";
const PAGE = "<!doctype html>\n<main>\n  <h1>Toolbar check</h1>\n</main>\n";

async function workspace(page: Page, op: "upload" | "delete", path: string, content = "") {
  return page.evaluate(
    async ({ op, path, content, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const headers: Record<string, string> = team ? { "x-kaiju-team": team } : {};
      if (op === "delete") {
        const q = encodeURIComponent(path);
        return (await fetch(`/v1/workspace/files?path=${q}`, { method: "DELETE", headers })).status;
      }
      const slash = path.lastIndexOf("/");
      const form = new FormData();
      form.set("path", path.slice(0, slash));
      form.set("file", new File([content], path.slice(slash + 1), { type: "text/plain" }));
      return (await fetch("/v1/workspace/files", { method: "POST", headers, body: form })).status;
    },
    { op, path, content, teamKey: TEAM_KEY },
  );
}

/** The row is one line: no taller than its fixed height, whatever it holds. */
async function expectOneRow(bar: Locator): Promise<void> {
  const box = await bar.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.height ?? 99).toBeLessThanOrEqual(40);
}

test("file toolbar: one row per file kind, preview tools in the row, folding and arrow keys", async ({
  chat,
  page,
}) => {
  const dir = `kobe-970-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await chat.open();
  expect(await workspace(page, "upload", `${dir}/page.html`, PAGE)).toBe(201);
  expect(await workspace(page, "upload", `${dir}/notes.md`, "# Notes\n\nalpha\n")).toBe(201);
  try {
    const files = filesSection(page);
    await files.getByRole("button", { name: "Refresh files" }).click();
    const tree = files.getByRole("tree", { name: "My files" });
    const row = (name: string) => tree.getByRole("treeitem", { name, exact: true });
    await row(dir).click();

    // An HTML page: the preview tools sit in the editor's one row (TB-3).
    await row("page.html").click();
    const html = page.getByRole("toolbar", { name: "page.html view" });
    await expect(html).toBeVisible();
    await expect(html.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(html.getByRole("button", { name: "Rendered", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByRole("toolbar", { name: "Preview tools" })).toHaveCount(0);
    await expectOneRow(html);

    // The width dropdown (or its More entry on a narrow column) sets Phone.
    const width = html.getByRole("button", { name: "Width: Desktop" });
    if (await width.isVisible()) {
      await width.click();
      await page.getByRole("menuitemradio", { name: "Phone" }).click();
      await expect(html.getByRole("button", { name: "Width: Phone" })).toBeVisible();
    }
    const frame = page.locator(`iframe[title="page.html"]`);
    await expect(frame).toBeVisible();

    // One Tab stop; the arrows move along the row.
    await html.getByRole("button", { name: "Save", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    const second = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
    expect(second).not.toBe("Save");
    await expect(html.locator("[tabindex='0']")).toHaveCount(1);
    await page.keyboard.press("Home");
    await expect(html.getByRole("button", { name: "Save", exact: true })).toBeFocused();

    // Narrow: the row stays one line; Save and the view switch never fold.
    await page.setViewportSize({ width: 900, height: 800 });
    await expectOneRow(html);
    await expect(html.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(html.getByRole("button", { name: "Raw", exact: true })).toBeVisible();
    const more = html.getByRole("button", { name: "More file actions" });
    if (await more.isVisible()) {
      await more.click();
      await expect(page.getByRole("menu")).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // Raw: the preview tools leave the row.
    await html.getByRole("button", { name: "Raw", exact: true }).click();
    await expect(html.getByRole("button", { name: /^Width: / })).toHaveCount(0);
    await expect(html.getByRole("button", { name: "Reload" })).toHaveCount(0);

    // A Markdown file: file and view tools only, one row.
    await row("notes.md").click();
    const md = page.getByRole("toolbar", { name: "notes.md view" });
    await expect(md).toBeVisible();
    await expectOneRow(md);
    await expect(md.getByRole("button", { name: /^Width: / })).toHaveCount(0);
    await md.getByRole("button", { name: "Raw", exact: true }).click();
    await expect(page.getByLabel("Edit notes.md")).toBeVisible();
    await page.getByLabel("Edit notes.md").click();
    await page.keyboard.type("x");
    // The unsaved dot on Save (TB-1).
    await expect(md.locator("[data-kaiju-unsaved]")).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+s");
    await expect(md.locator("[data-kaiju-unsaved]")).toHaveCount(0);
  } finally {
    await workspace(page, "delete", dir);
  }
});
