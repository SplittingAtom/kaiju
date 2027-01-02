import type { Page } from "@playwright/test";
import { Chat, expect, sectionHeader, sectionPanel, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi, railLayout, secondBrowser } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-1204 (Shared Folders UI1, UI4, UI5): the Workspace Rail's Shared Folders section and a
 * folder's page.
 *
 * Owner (KAIJU_USER, a Team admin): the section sits between Projects and My Files and opens from
 * the keyboard; its + opens New shared folder; the new folder is listed; files added on its page are
 * one version, show in the rail, open from there with the keyboard, and are saved in the editor and
 * renamed in the rail, each as a version, with no conversation using the folder; History restores one file; People, Used in and Settings are there, and no
 * conversation. On a phone the section is the one open.
 *
 * member2 (KAIJU_USER2 / KAIJU_PW2, a plain member; skipped without them) reads the folder and sees
 * no way to change it or to create one; the server refuses both too.
 *
 * Spends no model turn. Archives the folder at the end (its history keeps it from being deleted) and
 * puts the rail's layout back.
 */
const USER2 = process.env["KAIJU_USER2"];
const PW2 = process.env["KAIJU_PW2"];
const PHONE = { width: 390, height: 844 } as const;
const SECTION = "shared-folders";

interface Created {
  readonly id: string;
  readonly name: string;
}

const tree = (page: Page) =>
  sectionPanel(page, SECTION).getByRole("tree", { name: "Shared folders" });
const text = (name: string, body: string) => ({
  name,
  mimeType: "text/markdown",
  buffer: Buffer.from(body),
});

async function openSection(page: Page): Promise<void> {
  const header = sectionHeader(page, "Shared Folders");
  await expect(header).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
  await expect(header).toHaveAttribute("aria-expanded", "true");
}

test("a shared folder: made from the rail, filled on its page, read from the rail", async ({
  chat,
  page,
  browser,
}) => {
  const name = `kobe-1204-${Date.now().toString(36)}`;
  let id: string | undefined;
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  const layout = await railLayout(page);
  try {
    // UI1: between Projects and My Files, in the same accordion.
    const header = sectionHeader(page, "Shared Folders");
    await sectionHeader(page, "Projects").focus();
    await page.keyboard.press("ArrowDown");
    await expect(header).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(sectionHeader(page, "My Files")).toBeFocused();
    await page.keyboard.press("ArrowUp");
    if ((await header.getAttribute("aria-expanded")) === "true") await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(header).toHaveAttribute("aria-expanded", "true");

    // UI4: its + creates a shared folder.
    await header.hover();
    await page
      .locator(`[data-kaiju-section-header="${SECTION}"]`)
      .getByRole("link", { name: "New shared folder" })
      .click();
    const create = page.getByRole("dialog", { name: "New shared folder" });
    await expect(create).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await create.getByLabel("Name").fill(name);
    await create.getByLabel("Who can edit").selectOption({ label: "Only people I choose" });
    const answer = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/v1/projects"),
    );
    await create.getByRole("button", { name: "Create shared folder" }).click();
    id = ((await (await answer).json()) as Created).id;
    const panel = panelOf(page);
    await panel.getByRole("link", { name, exact: true }).click({ timeout: SHELL_TIMEOUT_MS });

    // Files: two added together are one version.
    await panel
      .getByRole("button", { name: "Add files" })
      .first()
      .click({ timeout: SHELL_TIMEOUT_MS });
    const add = page.getByRole("dialog", { name: "Add files" });
    await add
      .getByLabel("Files", { exact: true })
      .setInputFiles([text("a.md", "first\n"), text("b.md", "other\n")]);
    await add.getByRole("button", { name: "Add files" }).click();
    await expect(panel.getByRole("rowheader", { name: "a.md" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const history = await pageApi<{ commits: readonly { seq: number }[] }>(
      page,
      "GET",
      `/v1/projects/${id}/commits`,
    );
    expect(history.json.commits).toHaveLength(1);

    // SF9: a deleted file comes back from History.
    await panel.getByRole("button", { name: "Delete a.md" }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await expect(panel.getByRole("rowheader", { name: "a.md" })).toHaveCount(0);
    await panel.getByRole("tab", { name: "History", exact: true }).click();
    await panel.getByRole("button", { name: `#${history.json.commits[0]?.seq} changes` }).click();
    await panel.getByText("All 2 files at this version").click();
    await panel.getByRole("button", { name: "Restore a.md from this version" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Restore file" }).click();
    await expect(panel.getByRole("cell", { name: "Restore a.md from #1" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await panel.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(panel.getByRole("rowheader", { name: "a.md" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });

    // UI5: the other tabs; never conversations.
    await panel.getByRole("tab", { name: "People", exact: true }).click();
    await expect(panel.getByLabel("Who can edit")).toHaveValue("chosen");
    await panel.getByRole("tab", { name: "Used in", exact: true }).click();
    await expect(panel.getByText("Not attached to any project.")).toBeVisible();
    await panel.getByRole("tab", { name: "Settings", exact: true }).click();
    await expect(panel.getByLabel("Name")).toHaveValue(name);

    // The rail lists it and opens its file with the keyboard; no conversation uses the folder.
    await chat.open();
    await openSection(page);
    const row = tree(page).getByRole("treeitem", { name, exact: true });
    await row.focus();
    await page.keyboard.press("ArrowRight");
    await expect(row).toHaveAttribute("aria-expanded", "true");
    const file = tree(page).getByRole("treeitem", { name: "a.md", exact: true });
    await expect(file).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await file.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("tab", { name: /a\.md/ })).toBeVisible();
    await expect(page.getByRole("tabpanel").getByText("first")).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });

    // SV1: Save in the editor and Rename in the rail are versions of the folder, without a checkout.
    await page.getByRole("button", { name: "Raw", exact: true }).click();
    const editor = page.getByLabel("Edit a.md");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("second");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await tree(page).getByRole("treeitem", { name: "b.md", exact: true }).focus();
    await page.keyboard.press("F2");
    const rename = page.getByRole("dialog", { name: "Rename b.md" }).getByRole("textbox");
    await rename.fill("c.md");
    await rename.press("Enter");
    await expect(tree(page).getByRole("treeitem", { name: "c.md", exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const after = await pageApi<{ commits: readonly unknown[] }>(
      page,
      "GET",
      `/v1/projects/${id}/commits`,
    );
    // Added, deleted, restored, saved, renamed.
    expect(after.json.commits).toHaveLength(5);

    // ac-4: a phone's drawer keeps this section the one open.
    await page.setViewportSize(PHONE);
    await page.getByRole("button", { name: "Show the Workspace Rail" }).click();
    const drawer = page.getByRole("dialog", { name: "Workspace Rail" });
    const phoneHeader = sectionHeader(page, "Shared Folders");
    await expect(phoneHeader).toBeVisible();
    if ((await phoneHeader.getAttribute("aria-expanded")) !== "true") await phoneHeader.click();
    await expect(drawer.locator("[data-kaiju-section][data-open]")).toHaveCount(1);
    await expect(tree(page).getByRole("treeitem", { name, exact: true })).toBeVisible();
    await drawer.getByRole("button", { name: "Close the Workspace Rail" }).click();
    await page.setViewportSize({ width: 1440, height: 900 });

    if (!USER2 || !PW2) return;
    const other = await secondBrowser(browser, USER2, PW2);
    try {
      await new Chat(other).showBothPanels();
      await openSection(other);
      await expect(tree(other).getByRole("treeitem", { name, exact: true })).toBeVisible({
        timeout: SHELL_TIMEOUT_MS,
      });
      // SF4: a plain member gets no +, in either section; the server refuses too.
      for (const label of ["New project", "New shared folder"]) {
        await expect(other.getByRole("link", { name: label, exact: true })).toHaveCount(0);
      }
      const refused = await pageApi(other, "POST", "/v1/projects", { name, kind: "folder" });
      expect(refused.status).toBe(403);
      await other.goto(`/me/folders/${id}`);
      const reader = panelOf(other);
      await expect(reader.getByText("You can read this folder, not change it.")).toBeVisible({
        timeout: SHELL_TIMEOUT_MS,
      });
      await expect(reader.getByRole("button", { name: "Download a.md" })).toBeVisible();
      await expect(reader.getByRole("button", { name: "Add files" })).toHaveCount(0);
      await expect(reader.getByRole("button", { name: "Delete a.md" })).toHaveCount(0);
    } finally {
      await other.context().close();
    }
  } finally {
    await page.setViewportSize({ width: 1440, height: 900 });
    if (id !== undefined) await pageApi(page, "PATCH", `/v1/projects/${id}`, { archived: true });
    await pageApi(page, "PUT", "/v1/team/workspace-rail", layout);
  }
});
