import type { Locator, Page } from "@playwright/test";
import { expect, test, type Chat } from "./support/chat.js";
import { RUN_TIMEOUT_MS, SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-965 (SKB-5): the skill builder beside the chat (KOBE-961..964, docs/specs/skill-builder.md).
 *
 * In one conversation (KAIJU_USER, the owner): `/skill` puts the request to skill-creator in the
 * message box; sent, the agent starts the draft and the builder opens by itself in the artifact
 * column. An agent edit shows as "Kaiju changed this draft at …" with a red/green diff, and Undo
 * puts the draft back. During a later agent turn (the agent edits, then its bash sleeps) a manual
 * edit of SKILL.md is saved and held, listed in History, and lands when the turn ends. The Trigger
 * test shows its estimate (not run). Evals: with one case and no baseline the estimate says 1 run,
 * and Run evals completes it. The Test tab's chat answers one message and offers Save as eval case
 * (KOBE-982). The draft is deleted at the end and the thread goes to Trash.
 *
 * Needs the team's default agent to be Kaiju (skill-creator 1.4 with the draft tools), bash
 * without approval (as files-refresh), and a model for evals. Spends a few model turns and one
 * eval execution: `npx playwright test skill-builder`.
 */
const NAME = `e2e-skb-${Date.now().toString(36)}`;
const AGENT_LINE = `Agent line ${Date.now().toString(36)}.`;
const HELD_AGENT_LINE = `Second agent line ${Date.now().toString(36)}.`;
const MY_LINE = `My line ${Date.now().toString(36)}.`;
const BODY = "Instructions (SKILL.md body)";
const CASES = "evals/cases.yaml";
const ONE_CASE = [
  "cases:",
  "  - id: haiku-1",
  "    prompt: Write a haiku about autumn rain.",
  "    expect: {triggers: true}",
  "",
].join("\n");
/** A pattern matching `text` literally. */
const literal = (text: string): RegExp => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
/** How long the agent's bash holds its turn open after its edit, for the held edit. */
const HOLD_S = 90;

/** The builder of this spec's draft in the artifact column. */
function builderOf(page: Page): Locator {
  return page
    .locator("[data-skill-builder]")
    .filter({ has: page.getByRole("heading", { level: 2, name: NAME, exact: true }) });
}

async function section(builder: Locator, name: string): Promise<void> {
  const tab = builder
    .getByRole("tablist", { name: "Skill builder" })
    .getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Sends `/skill`'s request with directions that need no interview, and waits for the answer. */
async function startFromSlash(chat: Chat, page: Page): Promise<void> {
  await chat.composer.click();
  await chat.composer.pressSequentially("/skill");
  await page.getByRole("option", { name: /^\/skill, Make a skill from this/ }).click();
  await expect(chat.composer).toHaveValue(
    /^Use the skill-creator skill to turn this conversation into a reusable skill\./,
  );
  const request = await chat.composer.inputValue();
  await chat.ask(
    [
      request,
      `Name the skill ${NAME}: it answers with a haiku about the user's topic.`,
      "Do not ask me anything and skip validation and test runs: start my skill draft now with",
      "SKILL.md (frontmatter name and a description saying when to use it, and a short body)",
      `and ${CASES} with exactly one case. Then reply DONE.`,
    ].join(" "),
  );
}

async function deleteDraft(page: Page): Promise<void> {
  const builder = builderOf(page);
  if ((await builder.count()) === 0) return;
  try {
    await section(builder, "Overview");
    await builder.getByRole("button", { name: "Delete draft", exact: true }).click();
    await page
      .getByRole("alertdialog", { name: `Delete the draft ${NAME}?` })
      .getByRole("button", { name: "Delete draft" })
      .click();
    await expect(builderOf(page)).toHaveCount(0, { timeout: SHELL_TIMEOUT_MS });
  } catch (error) {
    console.warn(`skill-builder: could not delete the draft ${NAME}: ${String(error)}`);
  }
}

test("a skill made in chat: builder opens, diff and Undo, held edit, trigger estimate, eval Run, Test chat", async ({
  chat,
  page,
}) => {
  test.setTimeout(8 * RUN_TIMEOUT_MS);
  await chat.open();
  // `/skill` needs a conversation: one short turn first.
  await chat.ask("No tools. Reply with the single word READY.");
  try {
    // 1. /skill: the interview runs here, and the builder opens by itself.
    await startFromSlash(chat, page);
    const builder = builderOf(page);
    await expect(builder).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    await expect(builder.getByRole("tab", { name: "Overview", selected: true })).toBeVisible();

    // 2. An agent edit shows as a revision with a diff; Undo puts the draft back.
    await chat.ask(
      `With edit_skill_draft, add the line "${AGENT_LINE}" at the end of the ${NAME} SKILL.md body and nothing else. Then reply DONE.`,
    );
    await expect(
      // The notice's screen-reader live region repeats the text (sr-only), so skip it.
      builder
        .getByText(/^Kaiju changed this draft at .+: /)
        .and(builder.locator(":not([aria-live])"))
        .filter({ visible: true }),
    ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    // The notice showed the draft's creation first; it moves to this edit as the stream reports it.
    const diff = builder.getByRole("region", { name: "Changes to SKILL.md" });
    await expect(async () => {
      const show = builder.getByRole("button", { name: "Show changes", exact: true });
      if (await show.isVisible()) await show.click();
      await expect(diff.locator('[data-diff="added"]', { hasText: AGENT_LINE })).toBeVisible({
        timeout: 5_000,
      });
    }).toPass({ timeout: SHELL_TIMEOUT_MS });
    const undo = builder.getByRole("button", { name: "Undo", exact: true });
    await expect(undo).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
    await undo.click();
    await section(builder, "History");
    const revisions = builder.getByRole("list", { name: "Revisions, newest first" });
    await expect(revisions.getByRole("listitem").first()).toContainText(
      /· You · .* · put back revision \d+/,
      { timeout: SHELL_TIMEOUT_MS },
    );
    await section(builder, "Files");
    const body = builder.getByLabel(BODY, { exact: true });
    await expect(body).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(body).not.toHaveValue(literal(AGENT_LINE));

    // 3. A manual edit during the agent's turn is saved, held, and lands when the turn ends.
    await chat.send(
      `With edit_skill_draft, add the line "${HELD_AGENT_LINE}" at the end of the ${NAME} SKILL.md body. ` +
        `After that edit is saved, use the bash tool to run exactly this command once: sleep ${HOLD_S}. Then reply DONE.`,
    );
    await expect(
      builder.getByText(
        "The agent is working on this draft. Your edits are saved and apply when its turn ends.",
        { exact: true },
      ),
    ).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    await expect(body).toHaveValue(literal(HELD_AGENT_LINE), {
      timeout: SHELL_TIMEOUT_MS,
    });
    await body.fill(`${await body.inputValue()}\n${MY_LINE}\n`);
    await expect(
      builder.getByText(
        "Saved. The agent is working on this draft: your changes apply when its turn ends.",
        { exact: true },
      ),
    ).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await section(builder, "History");
    const held = builder.getByText("Held until the agent's turn ends", { exact: true });
    await expect(held).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(builder.getByText(/^Edit SKILL\.md, by you at /)).toBeVisible();
    await chat.waitForIdle();
    await expect(held).toHaveCount(0, { timeout: SHELL_TIMEOUT_MS });
    await expect(revisions.getByRole("listitem").first()).toContainText("· You ·");
    await section(builder, "Files");
    await expect(body).toHaveValue(literal(MY_LINE));
    await expect(body).toHaveValue(literal(HELD_AGENT_LINE));

    // 4. The Trigger test shows its cost before anything runs (not run here).
    await section(builder, "Overview");
    await builder
      .getByLabel("Should trigger (one prompt per line)", { exact: true })
      .fill("Write a haiku about autumn rain.");
    await builder
      .getByLabel("Near misses (one prompt per line)", { exact: true })
      .fill("Summarise this spreadsheet in a table.");
    await expect(builder.getByText(/\b\d+ model calls? on .+, from your budget\.$/)).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(builder.getByRole("button", { name: "Run trigger test" })).toBeEnabled();

    // 5. Evals: one case, no baseline, so the estimate says 1 run; Run evals completes it.
    await section(builder, "Files");
    await builder
      .getByRole("navigation", { name: "Files" })
      .getByRole("button", { name: CASES, exact: true })
      .click();
    const cases = builder.getByLabel(`Contents of ${CASES}`, { exact: true });
    await expect(cases).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await cases.fill(ONE_CASE);
    await expect(builder.getByText("All changes saved.", { exact: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await section(builder, "Evals");
    await builder.getByRole("checkbox", { name: "Compare with a no-skill baseline" }).uncheck();
    const estimate = builder.getByLabel("Estimate", { exact: true });
    await expect(estimate).toContainText(/(^|· )1 run\b/, { timeout: SHELL_TIMEOUT_MS });
    const run = builder.getByRole("button", { name: "Run evals", exact: true });
    await expect(run).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
    await run.click();
    const history = builder.getByRole("table", { name: "Eval history" });
    // Header plus this draft's one eval (a fresh draft has no other).
    await expect(history.getByRole("row")).toHaveCount(2, { timeout: SHELL_TIMEOUT_MS });
    await expect(history.getByRole("cell", { name: "Completed", exact: true })).toBeVisible({
      timeout: RUN_TIMEOUT_MS,
    });

    // 6. Test (KOBE-982): the test chat runs beside the conversation, answers, and the answer
    // offers Save as eval case. Last, since its message box would share the chat's name.
    await section(builder, "Test");
    const test = builder.getByRole("region", { name: "Test", exact: true });
    await expect(test).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const testBox = test.getByRole("textbox", { name: "Message", exact: true });
    await expect(testBox).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
    await testBox.fill("No tools. Reply with the single word PONG.");
    await testBox.press("Enter");
    const answer = test.locator('[data-role="assistant"]').filter({ hasText: /\S/ });
    await expect(answer.first()).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    await expect(test.getByRole("button", { name: "Save as eval case", exact: true })).toBeVisible({
      timeout: RUN_TIMEOUT_MS,
    });
  } finally {
    await deleteDraft(page);
  }
});
