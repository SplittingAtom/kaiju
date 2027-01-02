import type { Page } from "@playwright/test";
import { Chat, expect, filesSection, sectionPanel, test } from "./support/chat.js";
import { RUN_TIMEOUT_MS, SHELL_TIMEOUT_MS } from "./support/constants.js";
import {
  bashTurn,
  deleteWorkspacePath,
  pageApi,
  railLayout,
  secondBrowser,
  workspaceFile,
} from "./support/gate5.js";
import { panelOf } from "./support/panel.js";
import {
  answer,
  cleanUp,
  contentsOf,
  createPlace,
  expectMyFile,
  mountOf,
  removeFolder,
  saveCard,
  saveText,
  saveTurn,
  sha256,
  type Place,
  versionsOf,
  waitingCards,
} from "./support/shared-folders.js";

/**
 * KOBE-1214 ac-1: the Travel story of the Shared Folders spec (section 2) with three members.
 *
 * - The owner (KAIJU_USER, a Team admin) shares the My files folder Research with the workspace and
 *   attaches it to new conversations.
 * - A contributor nobody named on the folder (KAIJU_USER4 / KAIJU_PW4, a contributor of
 *   the Workspace) plans Japan 2027 in a project: her agent reads Research, saves the
 *   itinerary to the project and a find to Research, each after one approval.
 * - The owner's agent uses the find in a second project, Italy 2027.
 * - A plain member (KAIJU_USER2 / KAIJU_PW2) uses it in an ordinary conversation, can't change the
 *   folder, and can once the owner names them.
 * - The contributor drags a file onto the folder, where its name is taken: she is asked first.
 * - Two people change the same file: nobody's text is lost.
 * - Archived, the folder stays where it is attached, takes no change and goes nowhere new.
 *
 * Nothing depends on what a model says: the agents get exact commands, and what they read is checked
 * by the bytes that arrive in the member's own files, what they save by the card, the version and the
 * History. Six short model turns. For as long as it runs, every new conversation in the Workspace
 * gets the folder. Everything it makes is removed at the end; the two projects are archived, because
 * their conversations are in Trash.
 */
const CONTRIBUTOR = process.env["KAIJU_USER4"];
const CONTRIBUTOR_PW = process.env["KAIJU_PW4"];
const MEMBER = process.env["KAIJU_USER2"];
const MEMBER_PW = process.env["KAIJU_PW2"];

const HOTELS = "# Hotels\n\nKyoto: two places near the station\n";

/** The member's id, after checking that the account has the role the story needs. */
async function memberWithRole(page: Page, email: string, role: string): Promise<string> {
  const path = "/v1/team/members";
  const { json } = await pageApi<{ members: { userId: string; email: string; role: string }[] }>(
    page,
    "GET",
    path,
  );
  const found = json.members.find((m) => m.email.toLowerCase() === email.toLowerCase());
  expect(found?.role, `this account has to be a ${role} of the Workspace for this check`).toBe(
    role,
  );
  return found?.userId ?? "";
}

/** The chips of a conversation not started yet: what it will have. */
const chips = (page: Page) => page.getByRole("list", { name: "Shared folders" });

/** A conversation in a project that is not started yet. */
async function openIn(chat: Chat, project: Place): Promise<void> {
  await chat.open();
  await chat.page.goto(`/?project=${project.id}`);
  await expect(chat.composer).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
}

/** The History tab has this version, with who made it. */
async function expectInHistory(page: Page, url: string, message: string, author: RegExp) {
  await page.goto(url);
  const panel = panelOf(page);
  await panel
    .getByRole("tab", { name: "History", exact: true })
    .click({ timeout: SHELL_TIMEOUT_MS });
  const row = panel.getByRole("row").filter({ hasText: message });
  await expect(row).toHaveCount(1, { timeout: SHELL_TIMEOUT_MS });
  await expect(row).toContainText(author);
}

test("Travel: one shared folder, two projects, three members", async ({ chat, page, browser }) => {
  test.skip(
    !CONTRIBUTOR || !CONTRIBUTOR_PW,
    "KAIJU_USER4 and KAIJU_PW4 name a contributor of the workspace",
  );
  test.skip(
    !MEMBER || !MEMBER_PW,
    "KAIJU_USER2 and KAIJU_PW2 name a plain member of the workspace",
  );
  test.setTimeout(8 * RUN_TIMEOUT_MS);
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const dir = `kobe-1214-${tag}`;
  const steps: (() => Promise<unknown>)[] = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  const layout = await railLayout(page);
  steps.push(() => pageApi(page, "PUT", "/v1/team/workspace-rail", layout));
  try {
    await memberWithRole(page, CONTRIBUTOR ?? "", "contributor");
    const memberId = await memberWithRole(page, MEMBER ?? "", "member");

    // 1. Share with workspace, on the owner's own folder.
    steps.push(() => deleteWorkspacePath(page, dir));
    expect(await workspaceFile(page, `${dir}/hotels.md`, HOTELS)).toBe(201);
    await chat.showBothPanels();
    await filesSection(page).getByRole("button", { name: "Refresh files" }).click();
    const mine = filesSection(page).getByRole("tree", { name: "My files" });
    const row = mine.getByRole("treeitem", { name: dir, exact: true });
    await row.hover({ timeout: SHELL_TIMEOUT_MS });
    await row.getByRole("button", { name: `Actions for ${dir}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Share with workspace…" }).click();
    const dialog = page.getByRole("dialog", { name: `Share ${dir} with the workspace` });
    await expect(
      dialog.getByText("Everyone in this workspace will be able to read", { exact: false }),
    ).toBeVisible();
    await dialog.getByLabel("Shared folder name").fill(`Research ${tag}`);
    const shared = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/v1/projects/from-folder"),
    );
    await dialog.getByRole("button", { name: "Share", exact: true }).click();
    const research = (await (await shared).json()) as Place;
    expect(research.name).toBe(`Research ${tag}`);
    steps.push(() => removeFolder(page, research));
    await chat.openSection("Shared Folders");
    const folders = sectionPanel(page, "shared-folders").getByRole("tree", {
      name: "Shared folders",
    });
    await expect(folders.getByRole("treeitem", { name: research.name, exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(row).toHaveCount(0);
    expect(await contentsOf(page, research)).toEqual({ "hotels.md": sha256(HOTELS) });

    // 2. Attach to new conversations.
    await page.goto(`/me/folders/${research.id}#settings`);
    await panelOf(page)
      .getByRole("button", { name: "Attach to new conversations…" })
      .click({ timeout: SHELL_TIMEOUT_MS });
    const ask = page.getByRole("dialog", { name: /to new conversations\?$/ });
    await ask.getByRole("button", { name: "Attach to new conversations" }).click();
    const done = panelOf(page).getByText("Every new conversation now gets this folder.");
    const full = ask.getByRole("button", { name: "Replace" });
    await expect(done.or(full)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    expect(
      await full.isVisible(),
      "five folders are attached to new conversations already: take one off for this check",
    ).toBe(false);

    // 3. Japan 2027: the contributor's conversation has Research without attaching it.
    const cora = await secondBrowser(browser, CONTRIBUTOR, CONTRIBUTOR_PW);
    steps.push(() => cora.context().close());
    const planning = new Chat(cora);
    steps.push(() => planning.trashAll());
    steps.push(() => deleteWorkspacePath(cora, dir));
    const project = async (who: Page, name: string) => {
      const made = await createPlace(who, { name: `${name} ${tag}` });
      steps.push(() => pageApi(who, "PATCH", `/v1/projects/${made.id}`, { archived: true }));
      return made;
    };
    const japan = await project(cora, "Japan 2027");
    await openIn(planning, japan);
    await expect(chips(cora).getByText(research.name)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const itinerary = `${HOTELS}Day 1 ${tag}\n`;
    const ryokan = `Ryokan ${tag}\n`;
    await planning.ask(
      bashTurn(
        `mkdir -p /workspace/${dir} && cd /workspace/${dir}` +
          ` && { cat ${mountOf(research)}/hotels.md; echo 'Day 1 ${tag}'; } > itinerary.md` +
          ` && echo 'Ryokan ${tag}' > ryokan.md`,
      ),
    );
    await expectMyFile(cora, `${dir}/itinerary.md`, itinerary);
    const thread = await planning.threadId();

    // The itinerary goes to the project: one card, one version, no checkout.
    const from = (name: string) => `/workspace/${dir}/${name}`;
    await planning.send(saveTurn(japan, "itinerary.md", from("itinerary.md"), "Add the itinerary"));
    const first = await saveCard(cora, "project", japan, "itinerary.md");
    expect(await versionsOf(cora, japan)).toEqual([]);
    await answer(first, "Allow");
    await planning.waitForIdle();
    expect(await contentsOf(cora, japan)).toEqual({ "itinerary.md": sha256(itinerary) });
    expect(await versionsOf(cora, japan)).toMatchObject([
      { seq: 1, author_kind: "agent", message: "Add the itinerary" },
    ]);
    const held = await pageApi(cora, "GET", "/v1/me/checkouts");
    expect(JSON.stringify(held.json)).not.toContain(japan.id);

    // 4. The find goes to Research, for everybody.
    await planning.send(saveTurn(research, "ryokan.md", from("ryokan.md"), "Add the ryokan guide"));
    const second = await saveCard(cora, "shared folder", research, "ryokan.md");
    expect(await contentsOf(cora, research)).not.toHaveProperty("ryokan.md");
    await answer(second, "Allow");
    await planning.waitForIdle();
    expect((await contentsOf(cora, research))["ryokan.md"]).toBe(sha256(ryokan));
    expect((await versionsOf(cora, research))[0]).toMatchObject({
      author_kind: "agent",
      message: "Add the ryokan guide",
    });
    await expectInHistory(cora, `/me/projects/${japan.id}`, "Add the itinerary", /Agent.* for /);
    const folderPage = `/me/folders/${research.id}`;
    await expectInHistory(page, folderPage, "Add the ryokan guide", /Agent.* for /);
    // The owner opened the folder before that: the file is marked for them.
    await page.goto(folderPage);
    await expect(panelOf(page).getByRole("rowheader", { name: /^ryokan\.md New$/ })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });

    // The Italy project can use it: another member, another sandbox.
    const italy = await project(page, "Italy 2027");
    await openIn(chat, italy);
    await expect(chips(page).getByText(research.name)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const copy = `mkdir -p /workspace/${dir} && cp ${mountOf(research)}/ryokan.md ${from("found.md")}`;
    await chat.ask(bashTurn(copy));
    await expectMyFile(page, `${dir}/found.md`, ryokan);

    // 5. A quick question of a plain member, in an ordinary conversation.
    const paul = await secondBrowser(browser, MEMBER, MEMBER_PW);
    steps.push(() => paul.context().close());
    const quick = new Chat(paul);
    steps.push(() => quick.trashAll());
    steps.push(() => deleteWorkspacePath(paul, dir));
    await quick.open();
    await expect(chips(paul).getByText(research.name)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await quick.ask(bashTurn(copy));
    await expectMyFile(paul, `${dir}/found.md`, ryokan);

    // The member reads the folder and can't change it, nor can their agent.
    const before = await contentsOf(page, research);
    await quick.ask(saveTurn(research, "tips.md", from("found.md"), "Add tips"));
    // Its agent is not even offered the tool: nothing ran, nothing asks (KOBE-1211).
    await expect(paul.getByRole("region", { name: "Tool call save_shared_files" })).toHaveCount(0);
    await expect(waitingCards(paul)).toHaveCount(0);
    expect(await saveText(paul, research, "tips.md", "tips\n", null)).toBe(403);
    expect(await contentsOf(page, research)).toEqual(before);
    await paul.goto(`/me/folders/${research.id}`);
    const reading = panelOf(paul);
    await expect(reading.getByText("You can read this folder, not change it.")).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(reading.getByRole("button", { name: "Add files" })).toHaveCount(0);

    // Until the owner names them.
    const people = `/v1/projects/${research.id}/members`;
    expect((await pageApi(page, "POST", people, { user_id: memberId })).status).toBe(201);
    await paul.reload();
    await reading
      .getByRole("button", { name: "Add files" })
      .first()
      .click({ timeout: SHELL_TIMEOUT_MS });
    const add = paul.getByRole("dialog", { name: "Add files" });
    await add.getByLabel("Files", { exact: true }).setInputFiles({
      name: "tips.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("tips\n"),
    });
    await add.getByRole("button", { name: "Add files" }).click();
    await expect(reading.getByRole("rowheader", { name: "tips.md" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });

    // The contributor drags a file of her own onto the folder, where its name is taken (UI7).
    expect(await workspaceFile(cora, `${dir}/tips.md`, "hers\n")).toBe(201);
    await cora.goto(`/?thread=${thread}`);
    await planning.showBothPanels();
    await planning.openSection("Shared Folders");
    const tree = sectionPanel(cora, "shared-folders").getByRole("tree", { name: "Shared folders" });
    const open = tree.getByRole("treeitem", { name: research.name, exact: true });
    await expect(open).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await filesSection(cora).getByRole("button", { name: "Refresh files" }).click();
    const hers = filesSection(cora).getByRole("tree", { name: "My files" });
    const privateRow = hers.getByRole("treeitem", { name: dir, exact: true });
    await privateRow.click({ timeout: SHELL_TIMEOUT_MS });
    await hers
      .getByRole("treeitem", { name: "tips.md", exact: true })
      .dragTo(open, { timeout: SHELL_TIMEOUT_MS });
    const drop = cora.getByRole("dialog", { name: `Add tips.md to ${research.name}` });
    await expect(
      drop.getByText("Everyone in this workspace will be able to read this file."),
    ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const how = drop.getByRole("radiogroup", { name: "What to do with tips.md" });
    await expect(how.getByRole("radio", { name: "Save under a new name" })).toBeChecked();
    await expect(how.getByRole("radio", { name: "Overwrite" })).not.toBeChecked();
    await expect(drop.getByRole("button", { name: "Move", exact: true })).toBeEnabled();
    const unchanged = await contentsOf(page, research);
    expect(unchanged["tips.md"]).toBe(sha256("tips\n"));
    expect(Object.values(unchanged)).not.toContain(sha256("hers\n"));
    await drop.getByRole("textbox", { name: "New name for tips.md" }).fill("her-tips.md");
    await drop.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(drop).toHaveCount(0, { timeout: SHELL_TIMEOUT_MS });
    expect(await contentsOf(page, research)).toEqual({
      ...unchanged,
      "her-tips.md": sha256("hers\n"),
    });
    await expectMyFile(cora, `${dir}/tips.md`, "hers\n");

    // Two people change one file: the second is asked, and both texts are kept (SV2).
    if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
    await tree
      .getByRole("treeitem", { name: "hotels.md", exact: true })
      .click({ timeout: SHELL_TIMEOUT_MS });
    await cora.getByRole("button", { name: "Raw", exact: true }).click();
    const editor = cora.getByLabel("Edit hotels.md");
    await editor.click();
    await cora.keyboard.press("ControlOrMeta+a");
    await cora.keyboard.type("Cora");
    expect(await saveText(page, research, "hotels.md", "Chris\n", HOTELS)).toBe(200);
    await cora.getByRole("button", { name: "Save", exact: true }).click();
    const choice = cora.locator("[data-kaiju-save-conflict]");
    await expect(choice.getByRole("button", { name: "Replace" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    expect((await contentsOf(page, research))["hotels.md"]).toBe(sha256("Chris\n"));
    await choice.getByRole("button", { name: "Save as a copy" }).click();
    await expect
      .poll(async () => Object.values(await contentsOf(page, research)), {
        timeout: SHELL_TIMEOUT_MS,
      })
      .toEqual(expect.arrayContaining([sha256("Chris\n"), sha256("Cora")]));

    // Archived: it stays where it is, can't change and goes nowhere new (SF7).
    await page.goto(`${folderPage}#settings`);
    await panelOf(page)
      .getByRole("button", { name: "Archive…" })
      .click({ timeout: SHELL_TIMEOUT_MS });
    await page
      .getByRole("alertdialog", { name: `Archive ${research.name}?` })
      .getByRole("button", { name: "Archive folder" })
      .click();
    await expect(panelOf(page).getByRole("button", { name: "Unarchive…" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const kept = await pageApi(cora, "GET", `/v1/threads/${thread}/folders`);
    expect(JSON.stringify(kept.json)).toContain(research.id);
    expect(await saveText(cora, research, "late.md", "late\n", null)).toBe(409);
    const anew = `/v1/projects/${italy.id}/folders/${research.id}`;
    expect((await pageApi(page, "PUT", anew, {})).status).toBe(409);
  } finally {
    await chat.trashAll();
    await cleanUp(steps);
  }
});
