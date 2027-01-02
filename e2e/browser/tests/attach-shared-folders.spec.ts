import type { Page } from "@playwright/test";
import { Chat, expect, sectionHeader, sectionPanel, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi, railLayout, secondBrowser } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-1209 (Shared Folders AT1, AT2, AT9): attaching shared folders.
 *
 * Owner (KAIJU_USER, a Team admin): attaches a folder on a project's page; it is a link inside the
 * project in the rail; a new conversation in the project shows it above the message box; another
 * folder is ticked from the keyboard, is on the conversation once the first message created it, and
 * is marked active and detached from the rail's menu. A folder is then marked for new conversations,
 * shows in the next one and is taken off it.
 *
 * member2 (KAIJU_USER2 / KAIJU_PW2, a plain member; skipped without them) sees a project's folders
 * without the controls, and sees one detached while the page is open.
 *
 * One short model turn. Takes its own mark off, archives what it made and puts the layout back. When
 * the Workspace already has five marked folders, the marking part only checks the question, and
 * changes nothing.
 */
const USER2 = process.env["KAIJU_USER2"];
const PW2 = process.env["KAIJU_PW2"];

interface Made {
  readonly id: string;
}
interface Attached {
  readonly folders: readonly { readonly id: string }[];
}

const tree = (page: Page, section: string, name: string) =>
  sectionPanel(page, section).getByRole("tree", { name });

async function openSection(page: Page, name: string): Promise<void> {
  const header = sectionHeader(page, name);
  await expect(header).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  if ((await header.getAttribute("aria-expanded")) !== "true") await header.click();
}

test("shared folders: attached to a project, a conversation and every new one", async ({
  chat,
  page,
  browser,
}) => {
  const tag = Date.now().toString(36);
  const names = {
    project: `kobe-1209-p-${tag}`,
    brand: `kobe-1209-a-${tag}`,
    legal: `kobe-1209-b-${tag}`,
  };
  const made: string[] = [];
  const make = async (body: Record<string, unknown>) => {
    const { json } = await pageApi<Made>(page, "POST", "/v1/projects", body);
    made.push(json.id);
    return json.id;
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  const layout = await railLayout(page);
  let marked: string | undefined;
  try {
    const project = await make({ name: names.project });
    const brand = await make({ name: names.brand, kind: "folder" });
    const legal = await make({ name: names.legal, kind: "folder" });

    // AT1: on the project's page.
    await page.goto(`/me/projects/${project}`);
    const panel = panelOf(page);
    await panel
      .getByRole("button", { name: "Attach a folder" })
      .first()
      .click({ timeout: SHELL_TIMEOUT_MS });
    const dialog = page.getByRole("dialog", { name: "Attach a shared folder" });
    await dialog.getByLabel("Shared folder").selectOption({ label: names.brand });
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    await expect(panel.getByRole("link", { name: names.brand })).toBeVisible();

    // In the rail, inside the project; and above the message box of a conversation in it.
    await page.goto(`/?project=${project}`);
    await chat.showBothPanels();
    await openSection(page, "Projects");
    const projects = tree(page, "projects", "Projects");
    await projects.getByRole("treeitem", { name: names.project, exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    const link = projects.getByRole("treeitem", { name: names.brand, exact: true });
    await expect(link).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(link).toHaveAttribute("aria-level", "2");
    const chips = page.getByRole("list", { name: "Shared folders" });
    await expect(chips.getByText(names.brand)).toBeVisible();

    // AT2: before the first message, from the keyboard.
    const button = page.getByRole("button", { name: /^Shared folders/ });
    await button.focus();
    await page.keyboard.press("Enter");
    const choice = page.getByRole("checkbox", { name: names.legal });
    await choice.focus();
    await page.keyboard.press("Space");
    await expect(choice).toBeChecked();
    await expect(page.getByRole("checkbox", { name: names.brand })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await chat.ask("Reply with the single word OK.");
    const thread = await chat.threadId();
    const held = await pageApi<Attached>(page, "GET", `/v1/threads/${thread}/folders`);
    expect(held.json.folders.map((f) => f.id).sort()).toEqual([brand, legal].sort());

    // Active in the rail; its menu takes it off.
    await openSection(page, "Shared Folders");
    const row = tree(page, "shared-folders", "Shared folders").getByRole("treeitem", {
      name: names.legal,
      exact: true,
    });
    const active = row.getByRole("img", { name: "Active in this conversation" });
    await expect(active).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await row.focus();
    await page.keyboard.press("Shift+F10");
    await page.getByRole("menuitem", { name: "Detach from this conversation" }).click();
    await expect(active).toHaveCount(0);

    // AT9: for every new conversation.
    await page.goto(`/me/folders/${legal}#settings`);
    await panel
      .getByRole("button", { name: "Attach to new conversations…" })
      .click({ timeout: SHELL_TIMEOUT_MS });
    const ask = page.getByRole("dialog", { name: /to new conversations\?$/ });
    await expect(ask.getByText("This reaches everyone", { exact: false })).toBeVisible();
    await ask.getByRole("button", { name: "Attach to new conversations" }).click();
    const done = panel.getByText("Every new conversation now gets this folder.");
    const question = ask.getByRole("button", { name: "Replace" });
    await expect(done.or(question)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    if (await question.isVisible()) {
      await ask.getByRole("button", { name: "Cancel" }).click();
    } else {
      marked = legal;
      await chat.open();
      await page.getByRole("button", { name: `Take ${names.legal} off this conversation` }).click();
      await expect(chips.getByText(names.legal)).toHaveCount(0);
      await expect(page.getByLabel("Message", { exact: true })).toBeFocused();
    }

    if (!USER2 || !PW2) return;
    const other = await secondBrowser(browser, USER2, PW2);
    try {
      await new Chat(other).open();
      await other.goto(`/me/projects/${project}`);
      const reader = panelOf(other);
      const shown = reader.getByRole("link", { name: names.brand });
      await expect(shown).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
      await expect(reader.getByRole("button", { name: "Attach a folder" })).toHaveCount(0);
      await expect(reader.getByRole("button", { name: `Detach ${names.brand}` })).toHaveCount(0);
      await pageApi(page, "DELETE", `/v1/projects/${project}/folders/${brand}`);
      await expect(shown).toHaveCount(0, { timeout: SHELL_TIMEOUT_MS });
    } finally {
      await other.context().close();
    }
  } finally {
    if (marked !== undefined) {
      await pageApi(page, "DELETE", `/v1/projects/${marked}/attach-to-new`);
    }
    for (const id of made) await pageApi(page, "PATCH", `/v1/projects/${id}`, { archived: true });
    await pageApi(page, "PUT", "/v1/team/workspace-rail", layout);
  }
});
