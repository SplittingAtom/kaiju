import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { RUN_TIMEOUT_MS, SHELL_TIMEOUT_MS } from "./support/constants.js";
import { archiveProject, pageApi, preferences, putPreferences } from "./support/gate5.js";
import { panelOf } from "./support/panel.js";
import { cleanUp, createPlace, type Place, removeFolder } from "./support/shared-folders.js";
import { startBlankDraft } from "./support/workbench.js";

/**
 * KOBE-1214, steps 6 and 7 of the gate's runbook, as KAIJU_USER (a Team admin who may create agents
 * and skills).
 *
 * Step 6, the chat starts after KOBE-1204 split its code: a conversation by its address, from a
 * console page back to it, after switching Workspace and back (that part is left out for a member of
 * one Workspace), and the test chats of the agent and the skill builder: send, answer, open again, on
 * their page and beside the chat. No page error meanwhile. Sending and answering beside the chat is in
 * `agent-builder.spec.ts` and `skill-builder.spec.ts`; neither opens a test chat a second time.
 *
 * Step 7, nothing of a new conversation is lost: two side by side, each with its own text, project and
 * shared folder; the first sent, the second keeps its own, also into the pane that is left; offline,
 * text and choices come back and sending again works; and a message refused after its pane was closed
 * is in the next new conversation there. (A new conversation that was never sent ends with its second
 * pane: only closing the first one carries it over.)
 *
 * Five short model turns. Removes what it made, archives its projects, moves its conversations to
 * Trash and puts the stored layout and the Workspace back.
 */
type Steps = (() => Promise<unknown>)[];
const unique = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const ask = (word: string, tag: string) => `No tools. Reply with the single word ${word}. (${tag})`;

/** What the page threw and nobody caught, from now on. */
function pageErrors(page: Page): readonly string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? String(error)));
  return errors;
}

/** To Trash, once its run has settled. Under the Workspace the page is in. */
async function trash(page: Page, threadId: string): Promise<void> {
  const path = `/v1/threads/${encodeURIComponent(threadId)}`;
  await expect
    .poll(async () => (await pageApi(page, "DELETE", path)).status, { timeout: 60_000 })
    .not.toBe(409);
}

const messageBox = (scope: Locator) => scope.getByRole("textbox", { name: "Message", exact: true });
const answersIn = (scope: Locator) =>
  scope.locator('[data-role="assistant"]').filter({ hasText: /\S/ });

interface Team {
  readonly id: string;
  readonly name: string;
  readonly registry?: boolean;
  readonly state?: string;
}

/** The rail's Workspace menu, as in workspace-switch.spec.ts. */
async function switchTo(page: Page, line: Locator, name: string): Promise<void> {
  const nav = line.getByRole("navigation", { name: "Workspace" });
  await nav.getByRole("button").first().click();
  const list = page.getByRole("list", { name: "Your workspaces" });
  const target = list.getByRole("button").filter({ hasText: name }).first();
  await Promise.all([page.waitForEvent("load", { timeout: SHELL_TIMEOUT_MS }), target.click()]);
  await expect(nav.getByRole("button").first()).toHaveAttribute("title", name, {
    timeout: SHELL_TIMEOUT_MS,
  });
}

async function makeActive(page: Page, teamId: string): Promise<void> {
  await page.evaluate(async (id) => {
    await fetch("/v1/me/teams/active", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ teamId: id }),
    });
    window.localStorage.setItem("kaiju.lastTeamId", id);
  }, teamId);
}

test("the chat starts: by its address, from a console page and after switching Workspace", async ({
  chat,
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT_MS + 12 * SHELL_TIMEOUT_MS);
  const tag = unique();
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  const thread = await chat.ask(ask("READY", tag));
  const errors = pageErrors(page);

  /** The conversation with both messages, and a message box that takes text. */
  const expectConversation = async () => {
    await expect(chat.composer).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
    await expect(chat.userMessages).toHaveCount(1, { timeout: SHELL_TIMEOUT_MS });
    await expect(chat.userMessages).toContainText(tag);
    await expect(chat.answers.last()).toContainText("READY");
    expect(new URL(page.url()).searchParams.get("thread")).toBe(thread);
    await chat.composer.fill("still here");
    await expect(chat.composer).toHaveValue("still here");
    await chat.composer.fill("");
  };

  await test.step("by its address", async () => {
    await page.goto(`/?thread=${thread}`);
    await expectConversation();
  });

  await test.step("from a console page opened over it", async () => {
    await chat.railHeader.getByRole("link", { name: "Team console" }).click();
    const team = page.getByRole("dialog", { name: "Team console" });
    await expect(team.locator("[data-kaiju-console]").first()).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await team.getByRole("button", { name: "Close Team console" }).click();
    await expect(panelOf(page)).toHaveCount(0);
    await expectConversation();
  });

  await test.step("from a page the browser loaded first", async () => {
    await page.goto("/me/folders");
    const folders = page.getByRole("dialog", { name: "Shared folders", exact: true });
    await folders
      .getByRole("button", { name: "Close Shared folders" })
      .click({ timeout: SHELL_TIMEOUT_MS });
    await expect(panelOf(page)).toHaveCount(0);
    await expectConversation();
  });

  const mine = await pageApi<{ activeTeamId: string | null; teams: Team[] }>(
    page,
    "GET",
    "/v1/me/teams",
  );
  const working = mine.json.teams.filter(
    (t) => t.registry !== true && t.state !== "pending_deletion",
  );
  const here = working.find((t) => t.id === mine.json.activeTeamId);
  const other = working.find((t) => t.id !== here?.id);
  if (here !== undefined && other !== undefined) {
    await test.step("after switching Workspace and back", async () => {
      try {
        await switchTo(page, chat.railHeader, other.name);
        await expect(chat.composer).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
        expect(new URL(page.url()).searchParams.get("thread")).not.toBe(thread);
        await switchTo(page, chat.railHeader, here.name);
        // Its latest conversation opens: this one.
        await expect
          .poll(() => new URL(page.url()).searchParams.get("thread"), { timeout: SHELL_TIMEOUT_MS })
          .toBe(thread);
        await expectConversation();
      } finally {
        await makeActive(page, here.id);
      }
    });
  } else {
    test.info().annotations.push({
      type: "left out",
      description: "switching Workspace: this member has one",
    });
  }
  expect(errors).toEqual([]);
});

/** One message in a test chat, and its answer. */
async function askIn(scope: Locator, text: string, word: string): Promise<void> {
  await expect(messageBox(scope)).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
  await messageBox(scope).fill(text);
  await messageBox(scope).press("Enter");
  await expect(answersIn(scope).first()).toContainText(word, { timeout: RUN_TIMEOUT_MS });
}

/** A test chat that was opened again: empty, and ready for a message. */
async function expectFresh(scope: Locator): Promise<void> {
  await expect(messageBox(scope)).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
  await expect(messageBox(scope)).toHaveValue("");
  await expect(answersIn(scope)).toHaveCount(0);
  await messageBox(scope).fill("typed again");
  await expect(messageBox(scope)).toHaveValue("typed again");
  await messageBox(scope).fill("");
}

test("the agent builder's test chat: send, answer, open again, also beside the chat", async ({
  chat,
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT_MS + 8 * SHELL_TIMEOUT_MS);
  const tag = unique();
  const name = `e2e-1214-${tag}`;
  const steps: Steps = [];
  await chat.open();
  try {
    const made = await pageApi<{ agent: { id: string } }>(page, "POST", "/v1/agents", {
      scope: "personal",
      frontmatter: { name, description: "KOBE-1214 test chat spec" },
      prompt: "You answer in one short sentence.",
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const { id } = made.json.agent;
    steps.push(() => pageApi(page, "DELETE", `/v1/agents/${id}`));
    steps.push(() => pageApi(page, "DELETE", `/v1/threads/test?agent_id=${id}`));
    const errors = pageErrors(page);

    const openTest = async (scope: Locator) => {
      await scope
        .getByRole("tablist", { name: "Agent editor" })
        .getByRole("tab", { name: "Test", exact: true })
        .click({ timeout: SHELL_TIMEOUT_MS });
      await scope.getByRole("button", { name: "Test chat", exact: true }).click();
    };
    const close = (scope: Locator) =>
      scope.getByRole("button", { name: "Close test chat", exact: true }).click();

    await page.goto(`/agents/${id}`);
    const editor = panelOf(page);
    await openTest(editor);
    await askIn(editor, ask("PONG", tag), "PONG");
    await close(editor);
    await expect(messageBox(editor)).toHaveCount(0);
    await editor.getByRole("button", { name: "Test chat", exact: true }).click();
    await expectFresh(editor);
    await close(editor);

    // Beside the chat it runs inside the conversation's own runtime.
    await editor.getByRole("button", { name: "Edit beside chat", exact: true }).click();
    await expect(chat.composer).toHaveValue(/my agent/, { timeout: SHELL_TIMEOUT_MS });
    await chat.threadId();
    const builder = page
      .locator("[data-agent-builder]")
      .filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });
    await openTest(builder);
    await expectFresh(builder);
    await close(builder);
    await expect(chat.composer).toBeEnabled();
    expect(errors).toEqual([]);
  } finally {
    await cleanUp(steps);
  }
});

test("the skill builder's test chat: send, answer, open again, also beside the chat", async ({
  chat,
  page,
}) => {
  test.setTimeout(RUN_TIMEOUT_MS + 8 * SHELL_TIMEOUT_MS);
  const tag = unique();
  const name = `e2e-1214-${tag}`;
  const steps: Steps = [];
  await chat.open();
  try {
    await startBlankDraft(page, name);
    const draftPage = panelOf(page);
    await expect(draftPage.getByRole("heading", { level: 1, name })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const address = new URL(page.url()).pathname;
    const id = address.split("/").pop() ?? "";
    steps.push(() => pageApi(page, "DELETE", `/v1/skills/drafts/${id}`));
    const errors = pageErrors(page);

    await page.goto(`${address}?tab=test`);
    const created = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/v1/threads",
      { timeout: 2 * SHELL_TIMEOUT_MS },
    );
    const [made] = await Promise.all([created, askIn(draftPage, ask("PONG", tag), "PONG")]);
    const body = (await made.json()) as { thread_id?: string; threadId?: string };
    const thread = body.thread_id ?? body.threadId ?? "";
    expect(thread, JSON.stringify(body)).not.toBe("");
    steps.push(() => trash(page, thread));
    await draftPage.getByRole("button", { name: "New test chat", exact: true }).click();
    await expectFresh(draftPage);

    // Skill test chats are kept as conversations: this one opens by its address.
    await page.goto(`/?thread=${thread}`);
    await expect(chat.userMessages.first()).toContainText(tag, { timeout: SHELL_TIMEOUT_MS });
    await expect(chat.answers.last()).toContainText("PONG");

    await page.goto(address);
    await draftPage
      .getByRole("button", { name: "Open beside chat", exact: true })
      .click({ timeout: SHELL_TIMEOUT_MS });
    const builder = page
      .locator("[data-skill-builder]")
      .filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });
    const tab = builder
      .getByRole("tablist", { name: "Skill builder" })
      .getByRole("tab", { name: "Test", exact: true });
    await tab.click({ timeout: SHELL_TIMEOUT_MS });
    await expectFresh(builder.getByRole("region", { name: "Test", exact: true }));
    expect(errors).toEqual([]);
  } finally {
    await cleanUp(steps);
  }
});

/** What a member chose for a conversation that is not sent yet. */
interface Draft {
  readonly text: string;
  readonly project: Place;
  readonly folder: Place;
}

const pane = (page: Page, which: "primary" | "secondary") =>
  page.locator(`[data-kaiju-pane="${which}"]`);

const folderChip = (scope: Locator, folder: Place) =>
  scope.getByRole("button", { name: `Take ${folder.name} off this conversation`, exact: true });

async function splitNew(page: Page): Promise<void> {
  await pane(page, "primary").getByRole("button", { name: "Split", exact: true }).click();
  await page
    .getByRole("menu", { name: "Split" })
    .getByRole("menuitem", { name: "New conversation in split" })
    .click();
  await expect(messageBox(pane(page, "secondary"))).toBeFocused();
}

/** Chooses the project, ticks the folder and writes the text, as a member does. */
async function write(page: Page, scope: Locator, draft: Draft): Promise<void> {
  await scope.getByRole("button", { name: "Add to a project", exact: true }).click();
  await page
    .getByRole("radiogroup", { name: "Project for this conversation" })
    .getByRole("radio", { name: draft.project.name, exact: true })
    .click({ timeout: SHELL_TIMEOUT_MS });
  await scope.getByRole("button", { name: /^Shared folders/ }).click();
  const choice = page
    .getByRole("group", { name: "Shared folders for this conversation" })
    .getByRole("checkbox", { name: draft.folder.name, exact: true });
  await choice.click({ timeout: SHELL_TIMEOUT_MS });
  await expect(choice).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(choice).toHaveCount(0);
  await messageBox(scope).fill(draft.text);
  await expectDraft(scope, draft);
}

/** All of it is there, can be changed, and nothing of another draft is. */
async function expectDraft(scope: Locator, draft: Draft, not?: Draft): Promise<void> {
  await expect(messageBox(scope)).toHaveValue(draft.text, { timeout: SHELL_TIMEOUT_MS });
  await expect(
    scope.getByRole("heading", {
      level: 2,
      name: `New conversation in ${draft.project.name}`,
      exact: true,
    }),
  ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(folderChip(scope, draft.folder)).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
  if (not !== undefined) await expect(folderChip(scope, not.folder)).toHaveCount(0);
}

/** The conversation was created with the draft's project and folder, and not with the other's. */
async function expectCreatedWith(
  page: Page,
  scope: Locator,
  threadId: string,
  draft: Draft,
  not: Draft,
): Promise<void> {
  const held = await pageApi<{ folders: { id: string }[] }>(
    page,
    "GET",
    `/v1/threads/${threadId}/folders`,
  );
  const ids = held.json.folders.map((f) => f.id);
  expect(ids).toContain(draft.folder.id);
  expect(ids).not.toContain(not.folder.id);
  await expect(
    scope.getByRole("button", { name: `Project ${draft.project.name}`, exact: true }),
  ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
}

/** Two projects and two shared folders, a text for each, and the split as on a first visit. */
async function twoDrafts(
  page: Page,
  steps: Steps,
  tag: string,
): Promise<{ readonly one: Draft; readonly two: Draft }> {
  const before = await preferences(page);
  steps.push(() =>
    putPreferences(page, {
      split_panes: before["split_panes"] ?? {},
      collapsed_columns: before["collapsed_columns"] ?? {},
    }),
  );
  await putPreferences(page, { split_panes: {}, collapsed_columns: {} });
  const draft = async (word: string): Promise<Draft> => {
    const project = await createPlace(page, { name: `P ${word} ${tag}` });
    steps.push(() => archiveProject(page, project.id));
    const folder = await createPlace(page, { name: `F ${word} ${tag}`, kind: "folder" });
    steps.push(() => removeFolder(page, folder));
    return { text: ask(word, tag), project, folder };
  };
  const drafts = { one: await draft("FIRST"), two: await draft("SECOND") };
  await page.reload();
  await expect(messageBox(pane(page, "primary"))).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
  return drafts;
}

test("two new conversations keep their own text, project and folders; offline nothing is lost", async ({
  chat,
  page,
  context,
}) => {
  test.setTimeout(2 * RUN_TIMEOUT_MS + 10 * SHELL_TIMEOUT_MS);
  const steps: Steps = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  const first = pane(page, "primary");
  const second = pane(page, "secondary");
  const threadParam = () => new URL(page.url()).searchParams.get("thread");
  try {
    const { one, two } = await twoDrafts(page, steps, unique());
    await write(page, first, one);
    await splitNew(page);
    await expect(page.locator("[data-kaiju-split]")).toHaveAttribute(
      "data-kaiju-split",
      "side_by_side",
    );
    await write(page, second, two);
    await expectDraft(first, one, two);

    // The first is sent: the second keeps all of its own, meanwhile and afterwards.
    await messageBox(first).press("Enter");
    const sent = await chat.threadId();
    await expectDraft(second, two, one);
    await expect(answersIn(first).first()).toContainText("FIRST", { timeout: RUN_TIMEOUT_MS });
    await expectDraft(second, two, one);
    await expectCreatedWith(page, first, sent, one, two);
    await expect(messageBox(first)).toHaveValue("");

    // Its pane closes: the unsent one is in the pane that is left, with everything.
    await first.getByRole("button", { name: "Close this pane" }).click();
    await expect(second).toHaveCount(0);
    await expect.poll(threadParam).toBeNull();
    await expectDraft(first, two, one);

    // Offline: it isn't sent, the page says so, and nothing is gone.
    await context.setOffline(true);
    await messageBox(first).press("Enter");
    await expect(first.getByText(/^Kaiju is unreachable\./).first()).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expectDraft(first, two, one);
    expect(threadParam()).toBeNull();

    // Online again: the same message goes, with the same project and folder.
    await context.setOffline(false);
    await messageBox(first).press("Enter");
    const again = await chat.threadId();
    expect(again).not.toBe(sent);
    await expect(answersIn(first).first()).toContainText("SECOND", { timeout: RUN_TIMEOUT_MS });
    await expect(chat.userMessages).toHaveCount(1);
    await expectCreatedWith(page, first, again, two, one);
  } finally {
    await context.setOffline(false);
    // Before the folders go: a conversation that uses one keeps it from being deleted.
    await chat.trashAll();
    await cleanUp(steps);
  }
});

test("a message refused after its pane was closed is in the next new conversation there", async ({
  chat,
  page,
}) => {
  test.setTimeout(10 * SHELL_TIMEOUT_MS);
  const steps: Steps = [];
  await page.setViewportSize({ width: 1440, height: 900 });
  await chat.open();
  const second = pane(page, "secondary");
  const isCreation = (url: URL) => url.pathname === "/v1/threads";
  let release: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => (release = resolve));
  try {
    const { one, two } = await twoDrafts(page, steps, unique());
    await write(page, pane(page, "primary"), one);
    await splitNew(page);
    await write(page, second, two);
    // The creation waits until the pane is closed, and never reaches the server.
    await page.route(isCreation, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      await closed;
      await route.abort("connectionfailed");
    });
    const asked = page.waitForRequest((r) => r.method() === "POST" && isCreation(new URL(r.url())));
    const failed = page.waitForEvent("requestfailed", {
      predicate: (r) => r.method() === "POST" && isCreation(new URL(r.url())),
    });
    await messageBox(second).press("Enter");
    await asked;
    await second.getByRole("button", { name: "Close this pane" }).click();
    await expect(second).toHaveCount(0);
    release();
    await failed;
    await expectDraft(pane(page, "primary"), one, two);
    await splitNew(page);
    await expectDraft(second, two, one);
    await expectDraft(pane(page, "primary"), one, two);
  } finally {
    release();
    await page.unroute(isCreation);
    await cleanUp(steps);
  }
});
