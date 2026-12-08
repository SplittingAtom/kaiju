import type { FrameLocator, Page, Request, Response } from "@playwright/test";
import { expect, test } from "../support/chat.js";
import { RUN_TIMEOUT_MS } from "../support/constants.js";
import { FAKE_MODEL, longAnswer, pageApi } from "../support/gate5.js";
import { launchFromPlusMenu } from "../support/plus-apps.js";

/**
 * The Kaiju Explorer Gate (KOBE-441, spec §11): an MCP App in the conversation first, then from the
 * rail, in a real Chromium against a deployment (e2e/gate-apps.sh; the coordinator's runbook for
 * the gate install). One spec drives both runs:
 *
 * - k3d (`KAIJU_FAKE_MODEL=1`): the fake MCP server's `ui://e2e/explorer` test app and the scripted
 *   model, which calls the opening tool when told `tool: <name> <json>` and echoes its prompt;
 * - the gate install: Catalyst's Lakehouse Explorer and a real model.
 *
 * The app and its path come from the environment (the repository is public; nothing here names a
 * host): `KAIJU_APPS_CONNECTOR` (the connector's name), `KAIJU_APPS_OPEN` (the prompt that makes the
 * model call the opening tool), `KAIJU_APPS_PATH` (the tree items to click, comma separated, the
 * last one a table), `KAIJU_APPS_USE_TEXT` (what "Use in chat" inserts), `KAIJU_APPS_PROBES=1` (the
 * test app's probe buttons, k3d only) and `KAIJU_APPS_SECRET` (a credential that must appear in no
 * response the browser sees).
 */
const CONNECTOR = process.env["KAIJU_APPS_CONNECTOR"] ?? "e2e-apps";
const OPEN =
  process.env["KAIJU_APPS_OPEN"] ??
  (FAKE_MODEL
    ? 'tool: mcp__e2e_apps__open_explorer {"depth":"5"}'
    : "Open the lakehouse explorer.");
const PATH = (process.env["KAIJU_APPS_PATH"] ?? "c,c.n,c.n.t").split(",").map((s) => s.trim());
const USE_TEXT = process.env["KAIJU_APPS_USE_TEXT"] ?? "Use table `c.n.t`";
const PROBES = process.env["KAIJU_APPS_PROBES"] === "1";
/** The ARIA role of a tree item to click in the app (the test app: button; Catalyst: see the runbook). */
const ITEM_ROLE = (process.env["KAIJU_APPS_ITEM_ROLE"] ?? "button") as
  "button" | "treeitem" | "link";
/** The app's "Use in chat" control. */
const USE_LABEL = process.env["KAIJU_APPS_USE_LABEL"] ?? "Use in chat";
const SECRET = process.env["KAIJU_APPS_SECRET"] ?? "";

interface App {
  readonly appId: string;
  readonly connectorName: string;
  readonly title: string;
}

/**
 * Everything the browser received from Kaiju in this file's earlier tests (for the key check; one
 * worker runs the file in order, KAIJU_WORKERS=1, the config's default).
 */
const bodies: string[] = [];

function record(page: Page): { calls: () => number; posts: () => string[] } {
  const calls: Request[] = [];
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/v1\/team\/apps\/[0-9a-f]{64}\/calls$/.test(r.url())) {
      calls.push(r);
    }
    if (r.method() === "POST" && /\/v1\/threads\/[^/]+\/messages$/.test(r.url())) {
      posts.push(r.postData() ?? "");
    }
  });
  page.on("response", (r: Response) => {
    if (!new URL(r.url()).pathname.startsWith("/v1/")) return;
    void r
      .text()
      .then((t) => bodies.push(t))
      .catch(() => undefined);
  });
  return { calls: () => calls.length, posts: () => posts };
}

async function theApp(page: Page): Promise<App> {
  const listed = await pageApi<{ apps?: App[] }>(page, "GET", "/v1/team/apps");
  const app = (listed.json.apps ?? []).find((a) => a.connectorName === CONNECTOR);
  // Like picker.spec.ts: where the connector is not offered the file skips, except on k3d
  // (the scripted model), whose test server must have it.
  test.skip(
    app === undefined && !FAKE_MODEL,
    `SKIPPED: no app of connector "${CONNECTOR}" for this member (set KAIJU_APPS_CONNECTOR to the ` +
      "connector that offers the explorer; gate1: catalyst_2)",
  );
  expect(app, `the member has the ${CONNECTOR} app (GET /v1/team/apps)`).toBeDefined();
  return app as App;
}

/**
 * The rail's button for this app: by its tooltip, which names the connector (two connectors may
 * offer apps with the same title, as on k3d).
 */
// Apps launch from the composer's + menu since KOBE-559 (the rail lists only the picker):
// support/plus-apps.ts; "this conversation" or "a new conversation" follows from where the member is.

/** The app's frame inside the conversation (the card's), by its host-drawn title. */
function frameOf(page: Page, app: App): FrameLocator {
  return page
    .locator('[data-kaiju-scroll="messages"]')
    .frameLocator(`iframe[title="${app.title} (app from ${app.connectorName})"]`)
    .first();
}

/**
 * Every run of the thread: `GET …/runs` lists only the active and queued ones (a finished run
 * leaves it, which is why counting it after an answer gave 0), `GET …/feedback` the ended ones.
 */
async function everyRun(
  page: Page,
  threadId: string,
): Promise<{ active: string[]; ended: string[] }> {
  const live = await pageApi<{ runs?: { run_id: string }[] }>(
    page,
    "GET",
    `/v1/threads/${threadId}/runs`,
  );
  const ended = await pageApi<{ answers?: { run_id: string }[] }>(
    page,
    "GET",
    `/v1/threads/${threadId}/feedback`,
  );
  expect([live.status, ended.status]).toEqual([200, 200]);
  return {
    active: (live.json.runs ?? []).map((r) => r.run_id),
    ended: (ended.json.answers ?? []).map((r) => r.run_id),
  };
}

async function entriesText(page: Page, threadId: string): Promise<string> {
  const thread = await pageApi<{ entries?: unknown[] }>(page, "GET", `/v1/threads/${threadId}`);
  return JSON.stringify(thread.json.entries ?? []);
}

test("in the conversation: the app renders, calls once, gives a chip, inserts without sending; the send is fenced; reload and Expand", async ({
  chat,
  page,
}) => {
  const seen = record(page);
  await chat.open();
  const app = await theApp(page);
  const threadId = await chat.ask(OPEN);

  // The model's call renders the app in its tool card (MA10).
  const frame = frameOf(page, app);
  const first = frame.getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true });
  await expect(first).toBeVisible({ timeout: RUN_TIMEOUT_MS });
  const results = await pageApi<{ results?: { tool_call_id: string | null; view: string }[] }>(
    page,
    "GET",
    `/v1/threads/${threadId}/app-results`,
  );
  expect(
    (results.json.results ?? []).some((r) => r.tool_call_id !== null && r.view === "app"),
    "the tool card has its app (the claim matched what Pi sent)",
  ).toBe(true);

  // Expanding a node makes app calls through Kaiju (k3d: exactly one).
  const before = seen.calls();
  await first.click();
  await expect.poll(() => seen.calls()).toBeGreaterThan(before);
  if (FAKE_MODEL) expect(seen.calls() - before).toBe(1);

  // Down to the table: the chip shows.
  for (const name of PATH.slice(1)) {
    await frame.getByRole(ITEM_ROLE, { name, exact: true }).click();
  }
  await expect(page.getByText(new RegExp(`^Context from ${app.title}:`))).toBeVisible();

  // "Use in chat" inserts the text, marked, and sends nothing.
  const posted = seen.posts().length;
  await frame.getByRole("button", { name: USE_LABEL }).click();
  await expect(chat.composer).toHaveValue(USE_TEXT);
  await expect(page.locator("[data-kaiju-app-insert-from]")).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(seen.posts().length).toBe(posted);

  // The member confirms and sends: the run's prompt carries the fenced, untrusted block.
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await chat.composer.press("Enter");
  await chat.waitForIdle();
  expect(seen.posts().at(-1) ?? "").toContain('"app_context"');
  await expect
    .poll(() => entriesText(page, threadId), { timeout: RUN_TIMEOUT_MS })
    .toContain(`<app-context source=\\"connector:${app.connectorName}\\" untrusted=\\"true\\">`);
  if (FAKE_MODEL) await expect(chat.answers.last()).toContainText("app-context");

  // k3d: a long answer puts the card well above the fold, as the real model's answers did on the
  // gate install (KOBE-445: the reload opens at the bottom, and the card waited for a scroll).
  if (FAKE_MODEL) await chat.ask(longAnswer(""));

  // A reload rebuilds the app from the stored result: no app call at all. The thread opens at
  // its end; the member scrolls up to the card, which loads as it comes near.
  const beforeReload = seen.calls();
  await page.reload();
  const card = page.locator("[data-kaiju-app-card]").first();
  await expect(card).toBeAttached({ timeout: RUN_TIMEOUT_MS });
  await card.scrollIntoViewIfNeeded();
  await expect(
    frameOf(page, app).getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true }),
  ).toBeVisible({
    timeout: RUN_TIMEOUT_MS,
  });
  await page.waitForTimeout(2_000);
  expect(seen.calls()).toBe(beforeReload);

  // Expand moves the frame into the artifact column, and closing the tab brings it back.
  await page.getByRole("button", { name: "Expand", exact: true }).first().click();
  await expect(page.getByText("Opened in the side column").first()).toBeVisible();
  await page
    .getByRole("button", { name: `Close ${app.title}` })
    .first()
    .click();
  await expect(
    frameOf(page, app).getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true }),
  ).toBeVisible();
});

test("inside the app: a fetch out and the write tool fail; ui/open-link asks first and opens nothing when declined", async ({
  chat,
  page,
  context,
}) => {
  test.skip(!PROBES, "the test app's probes (k3d, KAIJU_APPS_PROBES=1)");
  await chat.open();
  const app = await theApp(page);
  await chat.ask(OPEN);
  const frame = frameOf(page, app);
  const body = frame.locator("body");
  await frame.getByRole("button", { name: "Probe fetch" }).click();
  await expect(body).toHaveAttribute("data-probe-fetch", "blocked");

  // KOBE-656: a site outside the connector's App links asks the member first, in Kaiju's own
  // dialog naming only the host; declining opens no tab and the app is told it was refused.
  const pagesBefore = context.pages().length;
  await frame.getByRole("button", { name: "Probe open link" }).click();
  const dialog = page.getByRole("dialog", { name: "Open a link?" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("example.com");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(body).toHaveAttribute("data-probe-link", /^denied:/);
  expect(context.pages()).toHaveLength(pagesBefore);

  await frame.getByRole("button", { name: "Probe write" }).click();
  await expect(body).toHaveAttribute("data-probe-write", "denied");
});

test("from the rail: a click inserts an app card with no run; the next run sees it", async ({
  chat,
  page,
}) => {
  record(page);
  await chat.open();
  const app = await theApp(page);
  await launchFromPlusMenu(page, app);
  const threadId = await chat.threadId();
  await expect(page.locator("[data-kaiju-app-card-entry]")).toBeVisible({
    timeout: RUN_TIMEOUT_MS,
  });
  await expect(
    frameOf(page, app).getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true }),
  ).toBeVisible({
    timeout: RUN_TIMEOUT_MS,
  });
  // No run at all: none active or queued, and none ended (the launch is not a turn).
  const launched = await everyRun(page, threadId);
  expect(launched, JSON.stringify(launched)).toEqual({ active: [], ended: [] });

  // The next question can refer to it: the model got the card's text, fenced as untrusted.
  await chat.ask(
    FAKE_MODEL
      ? "history?"
      : "Which app did I just open, and what did its first line of data say? Answer in one sentence.",
  );
  if (FAKE_MODEL) {
    await expect(chat.answers.last()).toContainText(
      `app-card source="connector:${app.connectorName}"`,
    );
    await expect(chat.answers.last()).toContainText("untrusted");
  }
  // Exactly one run in the thread's life: the question's (the launch made none), ended.
  await expect
    .poll(async () => JSON.stringify(await everyRun(page, threadId)), { timeout: RUN_TIMEOUT_MS })
    .toMatch(/^\{"active":\[\],"ended":\["[0-9a-f-]{36}"\]\}$/);
});

test("from the rail with no thread open: the new thread has the default agent and its follow-up is offered the app's tools (KOBE-458)", async ({
  chat,
  page,
}) => {
  record(page);
  await chat.open();
  const app = await theApp(page);
  const runnable = await pageApi<{ agents?: { id: string; name: string; default?: boolean }[] }>(
    page,
    "GET",
    "/v1/agents/runnable",
  );
  const preset = (runnable.json.agents ?? []).find((a) => a.default === true);
  expect(preset, "the server marks the new-conversation agent").toBeDefined();
  await launchFromPlusMenu(page, app);
  const threadId = await chat.threadId();
  await expect(page.locator("[data-kaiju-app-card-entry]")).toBeVisible({
    timeout: RUN_TIMEOUT_MS,
  });
  // ac-1: the thread pinned the agent a new conversation gets, and the composer names it.
  const thread = await pageApi<{ agent_id?: string | null }>(
    page,
    "GET",
    `/v1/threads/${threadId}`,
  );
  expect(thread.json.agent_id).toBe(preset?.id);
  // KOBE-901: the chip is the agent's icon, named by the agent.
  await expect(
    page.locator(`[data-kaiju-agent-chip][aria-label="${preset?.name ?? ""}"]`),
  ).toBeVisible();

  // ac-4, deterministic: the thread's connectors offer the app's own, on and usable (no key
  // missing), so a run with this agent lists it (the server test asserts `run.start.mcp`).
  const listed = await pageApi<{
    connectors?: { connector_id: string; name: string; enabled: boolean; problem: unknown }[];
  }>(page, "GET", `/v1/threads/${threadId}/connectors`);
  expect(listed.status).toBe(200);
  expect(
    (listed.json.connectors ?? []).find((c) => c.name === app.connectorName),
    "the app's connector is on and usable in the launched thread",
  ).toMatchObject({ enabled: true, problem: null });

  // The follow-up runs with that agent; the model (scripted on k3d) then calls the app's opening
  // tool, and its result renders the app. With a real model that choice is the model's, so on the
  // gate install a miss is reported as a warning annotation, not a failure.
  await chat.ask(OPEN);
  const toolRan = async () => {
    const results = await pageApi<{ results?: { tool_call_id: string | null }[] }>(
      page,
      "GET",
      `/v1/threads/${threadId}/app-results`,
    );
    return (results.json.results ?? []).some((r) => r.tool_call_id !== null);
  };
  const poll = { timeout: RUN_TIMEOUT_MS, message: "a tool from the app's connector ran" };
  if (FAKE_MODEL) {
    await expect.poll(toolRan, poll).toBe(true);
  } else {
    const ran = await expect
      .poll(toolRan, poll)
      .toBe(true)
      .then(() => true)
      .catch(() => false);
    if (!ran) {
      test.info().annotations.push({
        type: "warning",
        description: `${poll.message}: the model answered without calling it (offered, not chosen)`,
      });
    }
  }
});

test("from the rail during a run: the launch waits as a chip and goes in after the run", async ({
  chat,
  page,
}) => {
  record(page);
  await chat.open();
  const app = await theApp(page);
  await chat.send(
    longAnswer("Write a numbered list of 40 short facts about tables, one per line."),
  );
  await chat.waitForBusy();
  await launchFromPlusMenu(page, app);
  const chip = page.getByText(`App: ${app.title} (waits for the run)`);
  await expect(chip).toBeVisible();
  await chat.waitForIdle();
  await expect(chip).toHaveCount(0);
  await expect(page.locator("[data-kaiju-app-card-entry]")).toBeVisible({
    timeout: RUN_TIMEOUT_MS,
  });
});

test("no credential reaches the browser or the frame", async ({ chat, page }) => {
  test.skip(SECRET === "", "KAIJU_APPS_SECRET names the credential to look for");
  // Every answer from Kaiju while the app opens from the rail and renders, frame document included.
  const seen: string[] = [];
  page.on("response", (r: Response) => {
    if (!new URL(r.url()).pathname.startsWith("/v1/")) return;
    void r
      .text()
      .then((t) => seen.push(t))
      .catch(() => undefined);
  });
  await chat.open();
  const app = await theApp(page);
  await launchFromPlusMenu(page, app);
  await chat.threadId();
  const frame = frameOf(page, app);
  await expect(frame.getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true })).toBeVisible({
    timeout: RUN_TIMEOUT_MS,
  });
  await frame.getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true }).click();
  await page.waitForTimeout(2_000);
  expect(
    seen.some((b) => /<!doctype html>/i.test(b)),
    "the frame document was seen",
  ).toBe(true);
  expect(seen.filter((b) => b.includes(SECRET))).toEqual([]);
  expect(bodies.filter((b) => b.includes(SECRET))).toEqual([]);
});
