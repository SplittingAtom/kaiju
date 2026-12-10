import type { Browser, Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";
import { pinTeam } from "./support/team.js";
import { uniqueWords } from "./support/unique.js";

/**
 * KOBE-959 (MWB-4): the Memory Workbench (KOBE-956..958, docs/specs/memory-workbench.md).
 *
 * 1. My memory › Workbench (KAIJU_USER): a pinned personal memory is Picked, whatever the prompt.
 * 2. My memory › Workbench: a personal memory that shares no word with the prompt and is far from
 *    it in meaning is under Not picked with "No word or meaning matched" (not eligible). Only the
 *    meaning search reads such a memory at all, so this needs an embedding model on the Site;
 *    without one the test is skipped (the preview says why). The memory must be among the 32
 *    nearest of KAIJU_USER's active personal memories: a fresh one far from the prompt is, unless
 *    that person keeps many active personal memories.
 * 3. Team console › Memory › Workbench (KAIJU_USER, a Team admin): with Whose view › A member set
 *    to member2 (KAIJU_USER2/KAIJU_PW2, a plain member), a personal memory member2 saves is
 *    counted ("n personal memories … hidden") and its text never shown, though it matches the
 *    prompt.
 *
 * Every memory is made through the API with unique words (support/unique.ts) and archived at the
 * end (memories are never deleted). Needs the memories switches on (Site and workspace). Four
 * previews (the limit is 20 a minute) and no model tokens: `npx playwright test memory-workbench`.
 */
const TEAM_KEY = "kaiju.lastTeamId";
const SECOND_USER = process.env["KAIJU_USER2"];
const SECOND_PW = process.env["KAIJU_PW2"];

interface Item {
  readonly id: string;
  readonly version: number;
}

/** One memory items API call as the signed-in person, in the page's active workspace. */
async function itemsApi(
  page: Page,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<Item> {
  const res = await page.evaluate(
    async ({ method, path, body, teamKey }) => {
      const team = window.localStorage.getItem(teamKey) ?? "";
      const r = await fetch(`/v1/memory/semantic/items${path}`, {
        method,
        headers: { "x-kaiju-team": team, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, text: await r.text() };
    },
    { method, path, body, teamKey: TEAM_KEY },
  );
  if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
  return JSON.parse(res.text) as Item;
}

/** A personal fact ("Only in this workspace"), pinned when asked. */
async function addPersonal(page: Page, statement: string, pinned = false): Promise<Item> {
  const item = await itemsApi(page, "POST", "", {
    scope: "user",
    kind: "fact",
    statement,
    tags: [],
    overrides: { lint: true },
  });
  if (!pinned) return item;
  return itemsApi(page, "POST", `/user/${item.id}/pin`, {
    pinned: true,
    expected_version: item.version,
  });
}

/** Archives what a test made; a failure here is reported, not thrown over the test's own. */
async function archivePersonal(page: Page, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    try {
      const now = await itemsApi(page, "GET", `/user/${id}`);
      await itemsApi(page, "POST", `/user/${id}/archive`, { expected_version: now.version });
    } catch (error) {
      console.warn(`memory-workbench: could not archive ${id}: ${String(error)}`);
    }
  }
}

async function openWorkbench(page: Page, path: string): Promise<Locator> {
  await page.goto(path);
  const panel = panelOf(page);
  const tab = panel.getByRole("tab", { name: "Workbench" });
  await tab.click({ timeout: SHELL_TIMEOUT_MS });
  await expect(panel.getByRole("tab", { name: "Workbench", selected: true })).toBeVisible();
  return panel;
}

async function preview(panel: Locator, prompt: string): Promise<Locator> {
  const form = panel.getByRole("form", { name: "Preview memories" });
  await form.getByRole("textbox", { name: "Prompt" }).fill(prompt);
  await form.getByRole("button", { name: "Preview", exact: true }).click();
  const results = panel.getByRole("region", { name: "Preview results" });
  await expect(results).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(results).not.toHaveAttribute("aria-busy", "true", { timeout: SHELL_TIMEOUT_MS });
  return results;
}

/** member2, signed in in a fresh context (no saved session), in the pinned team. */
async function signInSecond(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(SECOND_USER ?? "");
  await page.getByLabel("Password").fill(SECOND_PW ?? "");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"), {
    timeout: SHELL_TIMEOUT_MS,
  });
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await pinTeam(page);
  return page;
}

test("My memory › Workbench: a pinned memory is picked whatever the prompt", async ({ page }) => {
  const panel = await openWorkbench(page, "/me/memory?tab=workbench");
  const statement = `E2E pinned ${uniqueWords()} desk`;
  const made: string[] = [];
  try {
    made.push((await addPersonal(page, statement, true)).id);
    const results = await preview(panel, `What should I know about ${uniqueWords()}?`);
    await expect(panel.getByRole("heading", { name: /^Picked \(\d+\)$/ })).toBeFocused();
    const row = results
      .getByRole("list", { name: "Picked: Personal" })
      .getByRole("listitem", { name: statement });
    await expect(row).toBeVisible();
    await expect(row.getByText("Pinned", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: `Details: ${statement}` }).click();
    await expect(row.getByText(/^Can be picked because: pinned/)).toBeVisible();
    // The "Not picked" list is absent when every candidate was picked, so count rows, not text.
    await expect(
      results.getByRole("list", { name: "Not picked" }).getByRole("listitem", { name: statement }),
    ).toHaveCount(0);
  } finally {
    await archivePersonal(page, made);
  }
});

test("My memory › Workbench: a memory with no matching word is not eligible", async ({ page }) => {
  const panel = await openWorkbench(page, "/me/memory?tab=workbench");
  const topic = uniqueWords();
  const near = `${topic} garage code is in the wiki`;
  const far = `${uniqueWords()} budget review is in March`;
  const made: string[] = [];
  try {
    made.push((await addPersonal(page, near)).id);
    made.push((await addPersonal(page, far)).id);
    const form = panel.getByRole("form", { name: "Preview memories" });
    await form.getByRole("checkbox", { name: /Wait for meaning search/ }).check();
    const results = await preview(panel, `Where is the garage code for ${topic}?`);
    const used = results.getByText("Meaning search was used.", { exact: false });
    if (!(await used.isVisible())) {
      test.skip(true, "Meaning search did not run (no embedding model?): nothing to compare.");
    }
    // The near memory matched words; the far one only came from the meaning search.
    await expect(
      results.getByRole("list", { name: "Picked: Personal" }).getByRole("listitem", { name: near }),
    ).toBeVisible();
    const row = results
      .getByRole("list", { name: "Not picked" })
      .getByRole("listitem", { name: far });
    await expect(row).toBeVisible();
    await expect(row.getByText("No word or meaning matched", { exact: true })).toBeVisible();
    await expect(row.getByText(/^Not eligible: no word of the message matched it/)).toBeVisible();
    await row.getByRole("button", { name: `Details: ${far}` }).click();
    await expect(row.getByText(/^Nothing makes it eligible/)).toBeVisible();
    await expect(row.getByText("No word of the prompt matched.", { exact: true })).toBeVisible();
  } finally {
    await archivePersonal(page, made);
  }
});

test("Team console › Workbench: an admin sees a member's personal memories only as a count", async ({
  page,
  browser,
}) => {
  test.skip(!SECOND_USER || !SECOND_PW, "KAIJU_USER2 and KAIJU_PW2 name a second member");
  const member = await signInSecond(browser);
  const words = uniqueWords();
  const secret = `E2E ${words} sits by the north window`;
  const made: string[] = [];
  try {
    const me = await member.evaluate(async () => {
      const res = await fetch("/v1/me");
      return ((await res.json()) as { user: { id: string } }).user.id;
    });

    const panel = await openWorkbench(page, "/admin/team/memory?tab=workbench");
    await panel.getByRole("radio", { name: "A member" }).check();
    await panel.getByRole("combobox", { name: "Member", exact: true }).selectOption(me);
    const prompt = `Where does ${words} sit?`;
    const countHidden = async (results: Locator): Promise<number> => {
      const line = results.getByText(/ hidden\.|^No personal memories hidden\.$/);
      await expect(line).toBeVisible();
      const match = /(\d+) personal memor(?:y|ies)/.exec((await line.textContent()) ?? "");
      return match ? Number(match[1]) : 0;
    };
    const before = await countHidden(await preview(panel, prompt));

    made.push((await addPersonal(member, secret)).id);
    const results = await preview(panel, prompt);
    await expect.poll(() => countHidden(results), { timeout: SHELL_TIMEOUT_MS }).toBe(before + 1);
    await expect(
      results.getByText("Members see their own in My memory › Workbench.", { exact: false }),
    ).toBeVisible();
    await expect(results).not.toContainText(words);
  } finally {
    await archivePersonal(member, made);
    await member.context().close();
  }
});
