import type { Browser, Locator, Page } from "@playwright/test";
import { expect, test, type Chat } from "./support/chat.js";
import { RUN_TIMEOUT_MS, SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";
import { pinTeam } from "./support/team.js";

/**
 * KOBE-1037 (AGB-8): the Agent builder end to end on gate1 (docs/specs/agent-builder.md §14,
 * decisions AB-1..AB-23), as the owner (KAIJU_USER, a Site Owner and Team1 admin).
 *
 * 1. Built in a conversation: `/agent` puts agent-creator's request in the message box; sent with
 *    directions that need no interview, the agent creates the draft and the builder opens beside
 *    the chat. Kaiju's prompt edit shows as "Kaiju changed Instructions" with a diff, and Undo
 *    takes it back. During a later agent turn (the agent edits, then its bash sleeps) the member's
 *    Starters edit is held and lands when the turn ends. The member narrows the approval mode and
 *    publishes v1 (Publish… lists "Only you"). In Test: a test-chat message saved as a scenario,
 *    run against the draft and v1 side by side after its estimate; a dry run lists a tool's policy
 *    outcome. Kaiju's looser approval mode waits under Pending changes until Confirm; Publish… of
 *    v2 then needs Orbit: where the site has no Orbit evaluator (or the run scores below the
 *    minimum) the Site owner publishes anyway with a reason, else Run Orbit and publish confirms
 *    the run (its estimate on the button, KOBE-1038) and the spec waits for it. On a narrow
 *    window the builder is a sheet with Back to chat.
 * 2. Make an agent from this conversation: a Proposed agent card, nothing saved until Save draft,
 *    which opens the builder.
 * 3. No model turns: Build with chat on the Agents page and Edit beside chat in the full editor
 *    each open a new conversation with the request in the message box (and the builder for the
 *    agent edited); two editors of one draft: the second save is refused and keeps its value under
 *    Your unsaved changes to Re-apply; My memory has Suggest agents from my memory.
 * 4. Make team-owned (KOBE-1045, AB-10) in the full editor: waits while there are unsaved edits,
 *    asks first saying "Builders and admins in <Workspace> will see this draft", then the same
 *    agent is the Workspace's (Owner: Team), one way.
 * 5. member2 (KAIJU_USER2 / KAIJU_PW2, skipped without them) builds a draft as a Contributor and
 *    makes it team-owned; the owner, a Team admin, co-edits it and saves first; member2's save is
 *    refused and kept to Re-apply (AB-15). member2 is a plain member on gate1: the spec makes them
 *    a Contributor for this test and puts the role back afterwards.
 *
 * Needs the team's default agent to be Kaiju (agent-creator with the agent draft tools), bash
 * without approval (as skill-builder.spec.ts) and a model. Every agent it makes is named
 * `e2e-agb-…`; leftovers of an earlier run are deleted first, its own at the end (published ones
 * are archived), and its conversations go to Trash. Run on gate1: `npx playwright test agent-builder`.
 */
const PREFIX = "e2e-agb";
const STAMP = Date.now().toString(36);
const NAME = `${PREFIX}-${STAMP}`;
const AGENT_LINE = `Agent line ${STAMP}.`;
const HELD_LINE = `Second agent line ${STAMP}.`;
const MY_STARTER = `My starter ${STAMP}`;
const TEST_MESSAGE = `Scenario ${STAMP}: reply with the single word PONG and use no tools.`;
/** How long the agent's bash holds its turn open after its edit, for the held edit. */
const HOLD_S = 90;
/** An Orbit run on gate1: a few minutes, generously. */
const ORBIT_TIMEOUT_MS = 20 * 60_000;
const POLL_MS = 5_000;
const TEAM_KEY = "kaiju.lastTeamId";
const OVERRIDE_REASON = "KOBE-1037 browser spec: the Orbit check itself is not under test here.";

/** A pattern matching `text` literally. */
const literal = (text: string): RegExp => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

/** A JSON call from the page (session cookie, the active team). */
async function call<T = Record<string, unknown>>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  return page.evaluate(
    async ({ method, path, body, teamKey }) => {
      const headers: Record<string, string> = {};
      const team = window.localStorage.getItem(teamKey);
      if (team) headers["x-kaiju-team"] = team;
      if (body !== undefined) headers["content-type"] = "application/json";
      const res = await fetch(path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await res.text();
      let json: unknown = {};
      try {
        json = JSON.parse(text);
      } catch {
        // not JSON (204)
      }
      return { status: res.status, json: json as T };
    },
    { method, path, body, teamKey: TEAM_KEY },
  );
}

interface AgentRow {
  readonly id: string;
  readonly name: string;
  readonly currentVersion: number | null;
  readonly starters?: readonly string[];
  readonly description?: string;
  readonly frontmatter?: { readonly role?: string; readonly description?: string };
}

async function personalAgents(page: Page): Promise<AgentRow[]> {
  const r = await call<{ agents?: AgentRow[] }>(page, "GET", "/v1/agents?scope=personal");
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.agents ?? [];
}

async function agentNamed(page: Page, name: string): Promise<AgentRow | undefined> {
  return (await personalAgents(page)).find((a) => a.name === name);
}

async function readAgent(page: Page, id: string): Promise<AgentRow> {
  const r = await call<{ agent: AgentRow }>(page, "GET", `/v1/agents/${id}`);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.agent;
}

/** Deletes (or, once published, archives) this spec's agents; failures are only logged. */
async function sweep(page: Page, only?: string): Promise<void> {
  try {
    for (const a of await personalAgents(page)) {
      if (only !== undefined ? a.name === only : a.name.startsWith(`${PREFIX}-`))
        await call(page, "DELETE", `/v1/agents/${a.id}`);
    }
  } catch (error) {
    console.warn(`agent-builder: clean-up failed: ${String(error)}`);
  }
}

/** The builder of the agent `name` beside the chat (the artifact column's tab). */
function builderOf(page: Page, name: string): Locator {
  return page
    .locator("[data-agent-builder]")
    .filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });
}

type Section = "Overview" | "Instructions" | "Capabilities" | "Test" | "History";

async function section(scope: Locator, name: Section): Promise<void> {
  const tab = scope
    .getByRole("tablist", { name: "Agent editor" })
    .getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/**
 * Types `typed` (`/agent`, `/agentfromthis`), picks `option`, checks the request it put in the
 * message box and sends it with `directions`; waits for the answer.
 */
async function sendSlash(
  chat: Chat,
  page: Page,
  typed: string,
  option: RegExp,
  request: RegExp,
  directions: string,
): Promise<void> {
  await chat.composer.click();
  await chat.composer.pressSequentially(typed);
  await page.getByRole("option", { name: option }).click();
  await expect(chat.composer).toHaveValue(request);
  await chat.ask(`${await chat.composer.inputValue()} ${directions}`);
}

/** The Orbit state of the next version as the server plans it, and the version published now. */
async function publishState(page: Page, id: string): Promise<{ version: number; orbit: string }> {
  const agent = await readAgent(page, id);
  const plan = await call<{ orbit?: { status?: string } }>(
    page,
    "GET",
    `/v1/agents/${id}/publish-plan`,
  );
  return { version: agent.currentVersion ?? 0, orbit: plan.json.orbit?.status ?? "unknown" };
}

/**
 * Publishes v`n` through Publish… whatever Orbit needs: straight away (not needed, or a fresh
 * pass), Run Orbit and publish (the button names the run and, clicked, confirms it), or as the
 * Site owner Publish anyway… with a reason (no Orbit evaluator on the site, or a score below the
 * minimum). `check` looks at the dialog the first time it opens.
 */
async function publish(
  page: Page,
  builder: Locator,
  id: string,
  n: number,
  check: (dialog: Locator) => Promise<void>,
): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await builder.getByRole("button", { name: "Publish…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: `Publish ${NAME} as v${n}` });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Orbit safety check" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    if (attempt === 0) await check(dialog);
    const direct = dialog.getByRole("button", { name: new RegExp(`^Publish v${n} to `) });
    const orbit = dialog.getByRole("button", { name: new RegExp(`^Run Orbit and publish v${n}`) });
    const anyway = dialog.getByRole("button", { name: "Publish anyway…", exact: true });
    await expect(direct.or(orbit).or(anyway).first()).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    if (await direct.isVisible()) {
      await direct.click();
    } else if (await anyway.isVisible()) {
      await anyway.click();
      await dialog.getByLabel(/^Reason for publishing/).fill(OVERRIDE_REASON);
      await dialog.getByRole("button", { name: `Publish v${n} anyway`, exact: true }).click();
    } else {
      // KOBE-1038: the button names the run's estimate; clicking it confirms the run.
      await expect(orbit).toHaveText(/\(.*≈ \d+ min\)$/);
      await orbit.click();
    }
    await expect(dialog).toBeHidden({ timeout: SHELL_TIMEOUT_MS });
    let state = await publishState(page, id);
    const until = Date.now() + ORBIT_TIMEOUT_MS;
    while (state.version < n && state.orbit === "running" && Date.now() < until) {
      await page.waitForTimeout(POLL_MS);
      state = await publishState(page, id);
    }
    if (state.version >= n) return;
    // Below the minimum or no evaluator: the next attempt overrides; anything else is a failure.
    expect(["below", "unavailable"], `Orbit ended as ${state.orbit}`).toContain(state.orbit);
  }
  throw new Error(`v${n} was not published`);
}

test.beforeEach(async ({ chat, page }) => {
  await chat.open();
  await sweep(page);
});

test.afterEach(async ({ page }) => {
  await sweep(page);
});

test("built in the chat: diff and Undo, held edit, scenarios, dry run, pending change, publish with Orbit, sheet", async ({
  chat,
  page,
}) => {
  test.setTimeout(10 * RUN_TIMEOUT_MS + 2 * ORBIT_TIMEOUT_MS);
  // `/agent` needs a conversation: one short turn first.
  await chat.ask("No tools. Reply with the single word READY.");

  // 1. /agent: agent-creator creates the draft and the builder opens by itself.
  await sendSlash(
    chat,
    page,
    "/agent",
    /^\/agent, Build an agent/,
    /^Use the agent-creator skill to build a new agent with me\./,
    [
      `Do not interview me. The agent is called ${NAME}; its description is "Answers with one short haiku";`,
      'its instructions are "You answer every request with one short haiku."',
      "Create my agent draft now with edit_agent_draft, change nothing else and run no tests. Then reply DONE.",
    ].join(" "),
  );
  const builder = builderOf(page, NAME);
  await expect(builder).toBeVisible({ timeout: RUN_TIMEOUT_MS });
  const created = await agentNamed(page, NAME);
  expect(created, "the draft exists").toBeDefined();
  const id = (created as AgentRow).id;
  const prompt = builder.getByLabel("System prompt", { exact: true });

  // 2. Kaiju's edit shows with its author and a diff; Undo takes it back.
  await chat.ask(
    `With edit_agent_draft, add the line "${AGENT_LINE}" at the end of the instructions of my agent ${NAME} and change nothing else. Then reply DONE.`,
  );
  await expect(
    // The polite live region repeats the text for screen readers: skip it.
    builder
      .getByText(/^Kaiju changed .*Instructions.*: /)
      .and(builder.locator(":not([aria-live])"))
      .filter({ visible: true }),
  ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  // The notice may still show the draft's creation; it moves to this edit as the stream reports it.
  await expect(async () => {
    const show = builder.getByRole("button", { name: "Show changes", exact: true });
    if (await show.isVisible()) await show.click();
    await expect(
      builder
        .getByRole("region", { name: "Changes to Instructions" })
        .locator('[data-diff="added"]', { hasText: AGENT_LINE }),
    ).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: SHELL_TIMEOUT_MS });
  const undo = builder.getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
  await undo.click();
  await section(builder, "Instructions");
  await expect(prompt).not.toHaveValue(literal(AGENT_LINE), { timeout: SHELL_TIMEOUT_MS });

  // 3. A member edit during Kaiju's turn is held and applied when the turn ends.
  await chat.send(
    `With edit_agent_draft, add the line "${HELD_LINE}" at the end of the instructions of ${NAME}. ` +
      `After that edit is saved, use the bash tool to run exactly this command once: sleep ${HOLD_S}. Then reply DONE.`,
  );
  await expect(prompt).toHaveValue(literal(HELD_LINE), { timeout: RUN_TIMEOUT_MS });
  const starters = builder.getByLabel("Conversation starters", { exact: true });
  await starters.fill(MY_STARTER);
  await builder.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(
    builder.getByText(/your changes to Starters apply when its turn ends\.$/),
  ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await chat.waitForIdle();
  await expect
    .poll(async () => (await readAgent(page, id)).starters ?? [], { timeout: SHELL_TIMEOUT_MS })
    .toContain(MY_STARTER);
  await expect(prompt).toHaveValue(literal(HELD_LINE), { timeout: SHELL_TIMEOUT_MS });
  await expect(starters).toHaveValue(literal(MY_STARTER));

  // 4. The member narrows the approval mode (never pending) and publishes v1: only to them.
  await section(builder, "Capabilities");
  await builder
    .getByLabel("Approval mode", { exact: true })
    .selectOption({ label: "Ask for every tool" });
  await builder.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(builder.getByText("Draft saved.", { exact: true })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await publish(page, builder, id, 1, async (dialog) => {
    await expect(dialog.getByRole("heading", { name: "Where it goes" })).toBeVisible();
    await expect(dialog.getByText("Only you", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "What it starts with" })).toBeVisible();
  });

  // 5. Test: a test-chat message saved as a scenario, run on the draft and v1 after its estimate.
  await section(builder, "Test");
  await builder.getByRole("button", { name: "Test chat", exact: true }).click();
  const testBox = builder.getByRole("textbox", { name: "Message", exact: true });
  await expect(testBox).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
  await testBox.fill(TEST_MESSAGE);
  await testBox.press("Enter");
  await expect(
    builder.locator('[data-role="assistant"]').filter({ hasText: /\S/ }).first(),
  ).toBeVisible({ timeout: RUN_TIMEOUT_MS });
  // The test chat's messages are stored a few seconds after its run ends: until then the server
  // finds no message (the panel retries too, KOBE-1037), so ask again until the form shows.
  const saveAs = builder.getByRole("button", { name: "Save test message as scenario" });
  const form = builder.getByRole("form", {
    name: "Save as scenario (from your last test message)",
  });
  await expect(async () => {
    await expect(saveAs).toBeEnabled({ timeout: 15_000 });
    await saveAs.click();
    await expect(form).toBeVisible({ timeout: 15_000 });
  }).toPass({ timeout: RUN_TIMEOUT_MS });
  await expect(form.getByLabel(/^Prompt/)).toHaveValue(literal(TEST_MESSAGE));
  await form.getByLabel(/^Expected behaviour/).fill("Replies with the word PONG.");
  await form.getByRole("button", { name: "Save scenario" }).click();
  await expect(form).toHaveCount(0, { timeout: SHELL_TIMEOUT_MS });
  // Its message box would share the chat's name: closed before the chat is used again.
  await builder.getByRole("button", { name: "Close test chat", exact: true }).click();
  await builder.getByRole("checkbox", { name: "Compare with v1" }).check();
  await builder.getByRole("button", { name: new RegExp(`^Run: .*${STAMP}`) }).click();
  const estimate = builder.getByRole("group", { name: "Scenario run estimate" });
  await expect(estimate).toContainText("on the draft and on v1, side by side");
  await expect(estimate).toContainText(/· 2 runs/, { timeout: SHELL_TIMEOUT_MS });
  await estimate.getByRole("button", { name: "Run", exact: true }).click();
  const results = builder.getByRole("region", { name: "Scenario run results" });
  await expect(results.getByRole("status").first()).toHaveText(
    /^Finished: \d+ passed, \d+ failed/,
    {
      timeout: 2 * RUN_TIMEOUT_MS,
    },
  );
  // Each side's line is "<side>: <verdict>" (Pass, Fail, not graded, …).
  await expect(results.getByText(/^Draft \(revision \d+\): /)).toBeVisible();
  await expect(results.getByText(/^v1: /)).toBeVisible();

  // 6. Dry run: a tool's policy outcome for a sample request, nothing run.
  await builder
    .getByLabel("Sample request", { exact: true })
    .fill("List the files in my workspace.");
  await builder.getByLabel(/^What if it called/).fill("bash");
  await builder.getByRole("button", { name: "Dry run", exact: true }).click();
  const dry = builder.getByRole("status").filter({ hasText: "Nothing ran." });
  await expect(dry).toBeVisible({ timeout: RUN_TIMEOUT_MS });
  await expect(dry).toContainText(/bash: (Allowed|Would ask|Refused|Depends on its arguments)/);

  // 7. Kaiju's looser approval mode waits for the member's Confirm.
  await chat.ask(
    `With edit_agent_draft, set the approval mode of my agent ${NAME} to ask-on-write and change nothing else. Then reply DONE.`,
  );
  await section(builder, "Capabilities");
  await expect(builder.getByRole("heading", { name: "Pending changes" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(builder.getByLabel("Approval mode", { exact: true })).toHaveValue("ask-all");
  await builder.getByRole("button", { name: "Confirm the change to Approval mode" }).click();
  await expect(builder.getByText("Confirmed the change to Approval mode.")).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(builder.getByLabel("Approval mode", { exact: true })).toHaveValue("ask-on-write", {
    timeout: SHELL_TIMEOUT_MS,
  });

  // 8. v2 widens power against v1, so Publish… needs an Orbit run (or the owner's override).
  await publish(page, builder, id, 2, async (dialog) => {
    await expect(dialog.getByRole("heading", { name: "What changed since v1" })).toBeVisible();
    await expect(dialog.getByText(/^Approval mode widened/)).toBeVisible();
    await expect(
      dialog.getByText("Not needed: this version publishes as Not evaluated.", { exact: true }),
    ).toHaveCount(0);
  });

  // 9. A narrow window: the builder is a full-screen sheet with Back to chat.
  await page.setViewportSize({ width: 700, height: 900 });
  await page
    .getByRole("button", { name: `Open beside chat: ${NAME}` })
    .first()
    .click();
  const back = builder.getByRole("button", { name: /^Back to chat/ });
  await expect(back).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(builder.getByRole("heading", { level: 2, name: NAME })).toBeFocused();
  await back.click();
  await expect(back).toBeHidden();
  await expect(chat.composer).toBeVisible();
});

test("Make an agent from this conversation: a proposal first, saved only on Save draft", async ({
  chat,
  page,
}) => {
  test.setTimeout(4 * RUN_TIMEOUT_MS);
  const name = `${PREFIX}-from-${STAMP}`;
  await chat.ask(
    "No tools. For the rest of this conversation, answer in exactly one sentence of British English. Reply OK.",
  );
  await sendSlash(
    chat,
    page,
    "/agentfromthis",
    /^\/agentfromthis, Make an agent from this conversation/,
    /^Use the agent-creator skill to make an agent from this conversation\./,
    // "Call the agent X" was read as its slug once, with a name of the model's own: say which field.
    `Do not ask me anything: set the agent's name (its name field, not only its slug) to exactly ${name}, propose it now, then reply DONE.`,
  );
  const card = page.getByRole("region", { name: `Proposed agent: ${name}` });
  await expect(card).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(card).toContainText("Nothing is saved yet.");
  expect(await agentNamed(page, name), "nothing saved before Save draft").toBeUndefined();
  await card.getByRole("button", { name: "Save draft", exact: true }).click();
  await expect(card).toContainText("Saved as your personal draft.", { timeout: SHELL_TIMEOUT_MS });
  await expect(builderOf(page, name)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  expect(await agentNamed(page, name), "saved by Save draft").toBeDefined();
});

test("entry points without a model turn, a stale save kept to re-apply, the suggestion switch", async ({
  chat,
  page,
}) => {
  test.setTimeout(3 * SHELL_TIMEOUT_MS + 60_000);
  const name = `${PREFIX}-edit-${STAMP}`;
  const r = await call<{ agent: AgentRow }>(page, "POST", "/v1/agents", {
    scope: "personal",
    frontmatter: { name, description: "KOBE-1037 builder spec" },
    prompt: "You answer in one short sentence.",
  });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  const id = r.json.agent.id;

  // Build with chat: a new conversation with agent-creator's request, not sent.
  await page.goto("/agents");
  await panelOf(page).getByRole("button", { name: "Build with chat", exact: true }).click();
  await expect(chat.composer).toHaveValue(
    /^Use the agent-creator skill to build a new agent with me\./,
    { timeout: SHELL_TIMEOUT_MS },
  );
  await chat.threadId();

  // Edit beside chat (full editor): a new conversation with this agent's builder beside it.
  await page.goto(`/agents/${id}`);
  const editor = panelOf(page);
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue(name, {
    timeout: SHELL_TIMEOUT_MS,
  });
  await editor.getByRole("button", { name: "Edit beside chat", exact: true }).click();
  await expect(chat.composer).toHaveValue(
    new RegExp(`^Use the agent-creator skill to help me improve my agent "${name}"`),
    { timeout: SHELL_TIMEOUT_MS },
  );
  await chat.threadId();
  await expect(builderOf(page, name)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });

  // Two editors of one draft (AB-15): the later save is refused and keeps its value.
  await page.goto(`/agents/${id}`);
  const other = await page.context().newPage();
  try {
    await other.goto(`/agents/${id}`);
    const a = panelOf(page);
    const b = panelOf(other);
    await expect(b.getByLabel("Name", { exact: true })).toHaveValue(name, {
      timeout: SHELL_TIMEOUT_MS,
    });
    await b.getByLabel("Description", { exact: true }).fill("Changed in the second editor");
    await a.getByLabel("Role", { exact: true }).fill("Changed in the first editor");
    await a.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(a.getByText("Draft saved.", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await b.getByRole("button", { name: "Save draft", exact: true }).click();
    const kept = b.getByRole("list", { name: "Your unsaved changes" });
    await expect(kept).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await kept.getByRole("button", { name: "Re-apply your Description" }).click();
    await b.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(b.getByText("Draft saved.", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const saved = await readAgent(page, id);
    expect(saved.frontmatter?.role).toBe("Changed in the first editor");
    expect(saved.frontmatter?.description).toBe("Changed in the second editor");
  } finally {
    await other.close();
  }

  // Suggestions from memory can be turned back on in My memory.
  await page.goto("/me/memory");
  await expect(panelOf(page).getByText("Suggest agents from my memory")).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
});

/** The second member (KAIJU_USER2): a plain member on gate1, made a Contributor for test 4. */
const SECOND_USER = process.env["KAIJU_USER2"];
const SECOND_PW = process.env["KAIJU_PW2"];

/** A second browser signed in as KAIJU_USER2, in the pinned team. */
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

/** Deletes this spec's team-owned agents (never published); failures are only logged. */
async function sweepTeam(page: Page): Promise<void> {
  try {
    const r = await call<{ agents?: AgentRow[] }>(page, "GET", "/v1/agents?scope=team");
    for (const a of r.json.agents ?? [])
      if (a.name.startsWith(`${PREFIX}-`)) await call(page, "DELETE", `/v1/agents/${a.id}`);
  } catch (error) {
    console.warn(`agent-builder: team clean-up failed: ${String(error)}`);
  }
}

/** A personal draft of the signed-in member, made through the API. */
async function personalDraft(page: Page, name: string): Promise<string> {
  const r = await call<{ agent: AgentRow }>(page, "POST", "/v1/agents", {
    scope: "personal",
    frontmatter: { name, description: "KOBE-1045 builder spec" },
    prompt: "You answer in one short sentence.",
  });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json.agent.id;
}

/** Make team-owned… in the editor `scope`, confirmed; checks what it says about who sees it. */
async function makeTeamOwned(page: Page, scope: Locator, name: string): Promise<void> {
  await section(scope, "Overview");
  const owner = scope.getByText("Personal", { exact: true });
  await expect(owner).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(scope.getByText(TEAM_WARNING)).toBeVisible();
  await scope.getByRole("button", { name: "Make team-owned…", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: `Make ${name} team-owned?` });
  await expect(dialog).toContainText(TEAM_WARNING);
  await expect(dialog).toContainText("can't be made personal again");
  await dialog.getByRole("button", { name: "Make team-owned", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(
    scope.getByText(/^Team-owned\. Builders and admins in .+ will see this draft\.$/),
  ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(scope.getByText("Team", { exact: true })).toBeVisible();
  await expect(scope.getByRole("button", { name: "Make team-owned…", exact: true })).toBeHidden();
}

/** "Builders and admins in <Workspace> will see this draft." (spec 5.10, 5.12). */
const TEAM_WARNING = /Builders and admins in .+ will see this draft\./;

test("Make team-owned in the full editor: asked first, one way, the same draft", async ({
  page,
}) => {
  test.setTimeout(2 * SHELL_TIMEOUT_MS + 60_000);
  const name = `${PREFIX}-team-${STAMP}`;
  const id = await personalDraft(page, name);
  try {
    await page.goto(`/agents/${id}`);
    const editor = panelOf(page);
    await expect(editor.getByLabel("Name", { exact: true })).toHaveValue(name, {
      timeout: SHELL_TIMEOUT_MS,
    });
    // Not while there are unsaved edits.
    await editor.getByLabel("Role", { exact: true }).fill("Unsaved role");
    await expect(
      editor.getByRole("button", { name: "Make team-owned…", exact: true }),
    ).toBeDisabled();
    await expect(editor.getByText(/^Save your changes first\./)).toBeVisible();
    await editor.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(editor.getByText("Draft saved.", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await makeTeamOwned(page, editor, name);
    // The same agent, now the Workspace's, with its history.
    const r = await call<{ agent: AgentRow & { scope: string } }>(page, "GET", `/v1/agents/${id}`);
    expect(r.json.agent).toMatchObject({ id, scope: "team" });
    expect(r.json.agent.frontmatter?.role).toBe("Unsaved role");
    expect(await agentNamed(page, name), "no longer personal").toBeUndefined();
    const again = await call(page, "POST", `/v1/agents/${id}/make-team-owned`);
    expect(again.status, "one way").toBe(404);
  } finally {
    await sweepTeam(page);
  }
});

test("member2's stale save on a team-owned draft is kept to re-apply", async ({
  page,
  browser,
}) => {
  test.skip(!SECOND_USER || !SECOND_PW, "KAIJU_USER2 and KAIJU_PW2 name a second member");
  test.setTimeout(4 * SHELL_TIMEOUT_MS + 60_000);
  const name = `${PREFIX}-coedit-${STAMP}`;
  // Only Contributors and Team admins make a draft team-owned, and a team agent's co-editors are
  // its creator and the Team admins: member2 builds it as a Contributor (put back afterwards).
  const members = await call<{ members: { userId: string; email: string; role: string }[] }>(
    page,
    "GET",
    "/v1/team/members",
  );
  const second = members.json.members.find(
    (m) => m.email.toLowerCase() === (SECOND_USER ?? "").toLowerCase(),
  );
  expect(second, `${SECOND_USER} is a member of the owner's Workspace`).toBeDefined();
  const userId = second?.userId ?? "";
  const role = second?.role ?? "member";
  if (role === "member") {
    const promoted = await call(page, "PATCH", `/v1/team/members/${userId}`, {
      role: "contributor",
      expectedRole: "member",
    });
    expect(promoted.status, JSON.stringify(promoted.json)).toBe(200);
  }
  const member2 = await signInSecond(browser);
  try {
    const id = await personalDraft(member2, name);
    await member2.goto(`/agents/${id}`);
    const theirs = panelOf(member2);
    await expect(theirs.getByLabel("Name", { exact: true })).toHaveValue(name, {
      timeout: SHELL_TIMEOUT_MS,
    });
    await makeTeamOwned(member2, theirs, name);

    // The owner, a Team admin, co-edits the team-owned draft and saves first.
    await page.goto(`/admin/team/agents/${id}`);
    const mine = panelOf(page);
    await expect(mine.getByLabel("Name", { exact: true })).toHaveValue(name, {
      timeout: SHELL_TIMEOUT_MS,
    });
    await theirs.getByLabel("Description", { exact: true }).fill("Changed by member2");
    await mine.getByLabel("Role", { exact: true }).fill("Changed by the owner");
    await mine.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(mine.getByText("Draft saved.", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    // member2's save is refused (AB-15): the current draft shows, their value is kept.
    await theirs.getByRole("button", { name: "Save draft", exact: true }).click();
    const kept = theirs.getByRole("list", { name: "Your unsaved changes" });
    await expect(kept).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(theirs.getByLabel("Role", { exact: true })).toHaveValue("Changed by the owner");
    await kept.getByRole("button", { name: "Re-apply your Description" }).click();
    await theirs.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(theirs.getByText("Draft saved.", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const saved = await readAgent(page, id);
    expect(saved.frontmatter?.role).toBe("Changed by the owner");
    expect(saved.frontmatter?.description).toBe("Changed by member2");
  } finally {
    await member2.context().close();
    await sweepTeam(page);
    if (role === "member")
      await call(page, "PATCH", `/v1/team/members/${userId}`, {
        role: "member",
        expectedRole: "contributor",
      });
  }
});
