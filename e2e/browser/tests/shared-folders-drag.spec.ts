import type { Locator, Page } from "@playwright/test";
import { Chat, expect, filesSection, sectionHeader, sectionPanel, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import {
  archiveProject,
  deleteWorkspacePath,
  pageApi,
  railLayout,
  secondBrowser,
  workspaceFile,
} from "./support/gate5.js";
import { panelOf } from "./support/panel.js";
import {
  cleanUp,
  contentsOf,
  createPlace,
  expectMyFile,
  myFile,
  type Place,
  removeFolder,
  saveText,
  sha256,
  versionsOf,
} from "./support/shared-folders.js";

/**
 * KOBE-1214, step 8 of the gate's runbook: files and folders of My Files into a shared folder (UI7),
 * with a real mouse (`page.mouse`: pressed, moved in steps, let go) and by touch.
 *
 * - The owner (KAIJU_USER, a Team admin) drags a file, then a folder, onto a shared folder, onto a
 *   folder inside it, and onto that folder's row inside a project: Copy and Move; a taken name with
 *   Overwrite, whose old version History gives back; and a file from the computer.
 * - A plain member (KAIJU_USER2 / KAIJU_PW2; skipped without them) drags a file onto a folder they can
 *   only read: nothing is added, and the page says why.
 * - On a phone with touch, "Add to shared folder…" in a row's menu does the same.
 *
 * A browser test can't drag from the computer's own desktop: that one drop is made of the events a
 * browser sends, with a real File. Spends no model turn. Removes what it made, archives the project
 * and puts the rail's layout back. Not here: an item dragged out of an app's frame
 * (`frame-drag.spec.ts`), and that scrolling the rail with a finger starts no drag (by hand).
 */
const MEMBER = process.env["KAIJU_USER2"];
const MEMBER_PW = process.env["KAIJU_PW2"];
const DESKTOP = { width: 1440, height: 1000 } as const;
const PHONE = { width: 390, height: 844 } as const;

type Steps = (() => Promise<unknown>)[];
const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const myTree = (page: Page) => filesSection(page).getByRole("tree", { name: "My files" });
const foldersTree = (page: Page) =>
  sectionPanel(page, "shared-folders").getByRole("tree", { name: "Shared folders" });
const projectsTree = (page: Page) =>
  sectionPanel(page, "projects").getByRole("tree", { name: "Projects" });
/** A row by its path in the workspace: the same name can be in several folders. */
const rowAt = (tree: Locator, path: string) =>
  tree.locator(`[role="treeitem"][data-path="${path}"]`);

async function expand(row: Locator): Promise<void> {
  await expect(row).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  if ((await row.getAttribute("aria-expanded")) !== "true") await row.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
}

/** Files of My Files, made before the page lists them: path in `dir` to text. */
async function putFiles(page: Page, dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    expect(await workspaceFile(page, `${dir}/${path}`, text), path).toBe(201);
  }
}

/** Presses on `from` and moves to `to` in steps, as a hand does. The button is still down. */
async function dragOver(page: Page, from: Locator, to: Locator): Promise<void> {
  await to.scrollIntoViewIfNeeded();
  await from.scrollIntoViewIfNeeded();
  // On the row's name, not on the menu button at its end.
  const grip = async (row: Locator) => {
    const box = await row.boundingBox();
    if (!box) throw new Error("the row is not on screen");
    return { x: box.x + Math.min(70, box.width / 2), y: box.y + box.height / 2 };
  };
  const start = await grip(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 10, start.y + 5, { steps: 3 });
  const end = await grip(to);
  await page.mouse.move(end.x, end.y, { steps: 15 });
  await page.mouse.move(end.x + 2, end.y);
}

/** A drag that the row under the pointer takes: it is marked before the button is let go. */
async function dragOnto(page: Page, from: Locator, to: Locator): Promise<void> {
  await dragOver(page, from, to);
  await expect(to).toHaveAttribute("data-drop-target", "");
  await page.mouse.up();
  await expect(to).not.toHaveAttribute("data-drop-target", "");
}

/** The question every drop asks. `where` is "Brand", or "Brand / inside". */
const question = (page: Page, name: string, where: string) =>
  page.getByRole("dialog", { name: `Add ${name} to ${where}`, exact: true });

/** Answers it, and waits until it is done. */
async function answerWith(dialog: Locator, how: "Copy" | "Move"): Promise<void> {
  await expect(
    dialog.getByText(/^Everyone in this workspace will be able to read (this file|these files)\.$/),
  ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  const button = dialog.getByRole("button", { name: how, exact: true });
  await expect(button).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
  await button.click();
  await expect(dialog).toHaveCount(0, { timeout: SHELL_TIMEOUT_MS });
}

/** My Files no longer has it. */
const expectGone = (page: Page, path: string) =>
  expect.poll(() => myFile(page, path), { timeout: SHELL_TIMEOUT_MS }).toBeNull();

/** A shared folder with a folder inside it. */
async function folderWithInside(page: Page, steps: Steps, name: string): Promise<Place> {
  const folder = await createPlace(page, { name, kind: "folder" });
  steps.push(() => removeFolder(page, folder));
  expect(await saveText(page, folder, "taken.md", "the old text\n", null)).toBe(200);
  expect(await saveText(page, folder, "inside/keep.md", "keep\n", null)).toBe(200);
  return folder;
}

test("mouse: files and folders of My Files onto a shared folder, inside it and in a project", async ({
  chat,
  page,
}) => {
  test.setTimeout(12 * SHELL_TIMEOUT_MS);
  const tag = unique();
  const dir = `kobe-1214-drag-${tag}`;
  const steps: Steps = [];
  await page.setViewportSize(DESKTOP);
  await chat.open();
  const layout = await railLayout(page);
  steps.push(() => pageApi(page, "PUT", "/v1/team/workspace-rail", layout));
  try {
    steps.push(() => deleteWorkspacePath(page, dir));
    await putFiles(page, dir, {
      "one.md": "one\n",
      "two.md": "two\n",
      "three.md": "three\n",
      "taken.md": "the new text\n",
      "pack/a.md": "pack a\n",
      "pack/deep/b.md": "pack b\n",
      "box/c.md": "box c\n",
      "crate/d.md": "crate d\n",
    });
    const brand = await folderWithInside(page, steps, `Drag ${tag}`);
    const project = await createPlace(page, { name: `Drag project ${tag}` });
    steps.push(() => archiveProject(page, project.id));
    const link = `/v1/projects/${project.id}/folders/${brand.id}`;
    expect((await pageApi(page, "PUT", link, {})).status).toBeLessThan(300);
    steps.push(() => pageApi(page, "DELETE", link));

    // A new conversation in the project: its row comes first in the rail.
    await page.goto(`/?project=${project.id}`);
    await expect(chat.composer).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await chat.showBothPanels();
    await chat.openSection("Shared Folders");
    await filesSection(page).getByRole("button", { name: "Refresh files" }).click();
    const mine = myTree(page);
    await expand(rowAt(mine, dir));
    const root = `projects/${brand.slug}`;
    const shared = rowAt(foldersTree(page), root);
    await expand(shared);
    const inside = rowAt(foldersTree(page), `${root}/inside`);
    await expect(inside).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expand(rowAt(projectsTree(page), `projects/${project.slug}`));
    const linked = rowAt(projectsTree(page), root);
    await expand(linked);
    const linkedInside = rowAt(projectsTree(page), `${root}/inside`);
    await expect(linkedInside).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const my = (name: string) => rowAt(mine, `${dir}/${name}`);

    const want: Record<string, string> = {
      "taken.md": sha256("the old text\n"),
      "inside/keep.md": sha256("keep\n"),
    };
    let versions = (await versionsOf(page, brand)).length;
    /** Drops `name`, answers, and checks the folder's files: one new version, whatever the count. */
    const add = async (
      name: string,
      onto: Locator,
      where: string,
      how: "Copy" | "Move",
      gives: Record<string, string>,
    ) => {
      await test.step(`${how} ${name} to ${where}`, async () => {
        await dragOnto(page, my(name), onto);
        const dialog = question(page, name, where);
        await expect(dialog).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
        expect(await contentsOf(page, brand), "nothing before the answer").toEqual(want);
        await answerWith(dialog, how);
        for (const [path, text] of Object.entries(gives)) want[path] = sha256(text);
        expect(await contentsOf(page, brand)).toEqual(want);
        versions += 1;
        expect(await versionsOf(page, brand)).toHaveLength(versions);
      });
    };

    // Onto the shared folder: a file, then a folder with what is in it.
    await add("one.md", shared, brand.name, "Copy", { "one.md": "one\n" });
    await expectMyFile(page, `${dir}/one.md`, "one\n");
    await add("pack", shared, brand.name, "Copy", {
      "pack/a.md": "pack a\n",
      "pack/deep/b.md": "pack b\n",
    });
    await expectMyFile(page, `${dir}/pack/deep/b.md`, "pack b\n");

    // Onto a folder inside it.
    const insideName = `${brand.name} / inside`;
    await add("two.md", inside, insideName, "Move", { "inside/two.md": "two\n" });
    await expectGone(page, `${dir}/two.md`);
    await expect(my("two.md")).toHaveCount(0);
    await add("box", inside, insideName, "Copy", { "inside/box/c.md": "box c\n" });
    await expectMyFile(page, `${dir}/box/c.md`, "box c\n");

    // Onto the same folder inside the project, where it is a link.
    await add("three.md", linkedInside, insideName, "Copy", { "inside/three.md": "three\n" });
    await expect(rowAt(projectsTree(page), `${root}/inside/three.md`)).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await add("crate", linked, brand.name, "Move", { "crate/d.md": "crate d\n" });
    await expectGone(page, `${dir}/crate/d.md`);

    await test.step("a taken name: Overwrite, and History has the old version", async () => {
      await dragOnto(page, my("taken.md"), shared);
      const dialog = question(page, "taken.md", brand.name);
      const how = dialog.getByRole("radiogroup", { name: "What to do with taken.md" });
      await expect(how.getByRole("radio", { name: "Save under a new name" })).toBeChecked({
        timeout: SHELL_TIMEOUT_MS,
      });
      await how.getByRole("radio", { name: "Overwrite" }).check();
      await answerWith(dialog, "Copy");
      expect(await contentsOf(page, brand)).toEqual({
        ...want,
        "taken.md": sha256("the new text\n"),
      });
      const [, before] = await versionsOf(page, brand);

      await page.goto(`/me/folders/${brand.id}#history`);
      const panel = panelOf(page);
      await panel
        .getByRole("button", { name: `#${before?.seq} changes`, exact: true })
        .click({ timeout: SHELL_TIMEOUT_MS });
      await panel.getByText(/^All \d+ files at this version$/).click({ timeout: SHELL_TIMEOUT_MS });
      await panel
        .getByRole("button", { name: "Restore taken.md from this version", exact: true })
        .click();
      await page
        .getByRole("alertdialog")
        .getByRole("button", { name: "Restore file", exact: true })
        .click();
      await expect.poll(() => contentsOf(page, brand), { timeout: SHELL_TIMEOUT_MS }).toEqual(want);
    });

    await test.step("a file from the computer", async () => {
      await page.goto("/");
      await expect(chat.composer).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
      await chat.openSection("Shared Folders");
      await expand(shared);
      await expect(inside).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
      const name = `computer-${tag}.md`;
      const dataTransfer = await page.evaluateHandle((name) => {
        const data = new DataTransfer();
        data.items.add(new File(["from the computer\n"], name, { type: "text/markdown" }));
        return data;
      }, name);
      await inside.dispatchEvent("dragenter", { dataTransfer });
      await inside.dispatchEvent("dragover", { dataTransfer });
      await expect(inside).toHaveAttribute("data-drop-target", "");
      await inside.dispatchEvent("drop", { dataTransfer });
      await expect
        .poll(() => contentsOf(page, brand), { timeout: SHELL_TIMEOUT_MS })
        .toEqual({ ...want, [`inside/${name}`]: sha256("from the computer\n") });
      // Into the folder only, not also into My Files as a drop on the rest of the rail.
      expect(await myFile(page, `uploads/${name}`)).toBeNull();
    });
  } finally {
    // A drag that failed half way would hold the button for the clean-up too.
    await page.mouse.up();
    await cleanUp(steps);
  }
});

test("mouse: onto a folder one can only read, nothing is added and the page says why", async ({
  chat,
  page,
  browser,
}) => {
  test.skip(
    !MEMBER || !MEMBER_PW,
    "KAIJU_USER2 and KAIJU_PW2 name a plain member of the workspace",
  );
  test.setTimeout(6 * SHELL_TIMEOUT_MS);
  const tag = unique();
  const dir = `kobe-1214-read-${tag}`;
  const steps: Steps = [];
  await chat.open();
  try {
    const brand = await folderWithInside(page, steps, `Read only ${tag}`);
    const before = await contentsOf(page, brand);
    const paul = await secondBrowser(browser, MEMBER, MEMBER_PW);
    steps.push(() => paul.context().close());
    await paul.setViewportSize(DESKTOP);
    const layout = await railLayout(paul);
    steps.push(() => pageApi(paul, "PUT", "/v1/team/workspace-rail", layout));
    steps.push(() => deleteWorkspacePath(paul, dir));
    await putFiles(paul, dir, { "his.md": "his\n" });
    const his = new Chat(paul);
    await his.open();
    await his.openSection("Shared Folders");
    await filesSection(paul).getByRole("button", { name: "Refresh files" }).click();
    await expand(rowAt(myTree(paul), dir));
    const shared = rowAt(foldersTree(paul), `projects/${brand.slug}`);
    await expect(shared).toBeVisible({ timeout: SHELL_TIMEOUT_MS });

    await dragOver(paul, rowAt(myTree(paul), `${dir}/his.md`), shared);
    await expect(shared).not.toHaveAttribute("data-drop-target", "");
    await paul.mouse.up();
    await expect(paul.getByText("Nothing was added", { exact: true }).first()).toBeVisible();
    await expect(
      paul.getByText("You can read this folder, not change it.", { exact: true }).first(),
    ).toBeVisible();
    await expect(question(paul, "his.md", brand.name)).toHaveCount(0);
    expect(await contentsOf(page, brand)).toEqual(before);
    await expectMyFile(paul, `${dir}/his.md`, "his\n");
  } finally {
    await cleanUp(steps);
  }
});

test("touch: Add to shared folder… in a row's menu copies and moves", async ({
  chat,
  page,
  context,
  browser,
}) => {
  test.setTimeout(6 * SHELL_TIMEOUT_MS);
  const tag = unique();
  const dir = `kobe-1214-touch-${tag}`;
  const steps: Steps = [];
  await chat.open();
  const layout = await railLayout(page);
  steps.push(() => pageApi(page, "PUT", "/v1/team/workspace-rail", layout));
  try {
    steps.push(() => deleteWorkspacePath(page, dir));
    await putFiles(page, dir, { "one.md": "one\n", "pack/a.md": "pack a\n" });
    const brand = await folderWithInside(page, steps, `Touch ${tag}`);
    const want = await contentsOf(page, brand);

    const phoneContext = await browser.newContext({
      storageState: await context.storageState(),
      viewport: PHONE,
      hasTouch: true,
      isMobile: true,
    });
    steps.push(() => phoneContext.close());
    const phone = await phoneContext.newPage();
    await new Chat(phone).open();
    await phone.getByRole("button", { name: "Show the Workspace Rail" }).tap();
    const header = sectionHeader(phone, "My Files");
    await expect(header).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    if ((await header.getAttribute("aria-expanded")) !== "true") await header.tap();
    await expect(header).toHaveAttribute("aria-expanded", "true");
    const top = rowAt(myTree(phone), dir);
    await expect(top).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    if ((await top.getAttribute("aria-expanded")) !== "true") await top.tap();

    const add = async (name: string, how: "Copy" | "Move") => {
      const row = rowAt(myTree(phone), `${dir}/${name}`);
      await expect(row).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
      await row.getByRole("button", { name: `Actions for ${name}`, exact: true }).tap();
      await phone.getByRole("menuitem", { name: "Add to shared folder…" }).tap();
      const dialog = phone.getByRole("dialog", {
        name: `Add ${name} to a shared folder`,
        exact: true,
      });
      await dialog
        .getByRole("combobox")
        .selectOption({ label: brand.name }, { timeout: SHELL_TIMEOUT_MS });
      await answerWith(dialog, how);
    };
    await add("one.md", "Copy");
    want["one.md"] = sha256("one\n");
    expect(await contentsOf(page, brand)).toEqual(want);
    await expectMyFile(page, `${dir}/one.md`, "one\n");
    await add("pack", "Move");
    want["pack/a.md"] = sha256("pack a\n");
    expect(await contentsOf(page, brand)).toEqual(want);
    await expectGone(page, `${dir}/pack/a.md`);
  } finally {
    await cleanUp(steps);
  }
});
