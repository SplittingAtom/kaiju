import { createRequire } from "node:module";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { RUN_TIMEOUT_MS, SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-1171 (AU-D, spec docs/specs/ask-user.md §3, §10): the agent asks with `ask_user` and the
 * conversation shows the answer card. Its appearance is announced in the polite live region
 * without taking the focus from the message box; each question is a fieldset with its prompt as
 * legend; Mod+Alt+A jumps to the card, arrow keys move in a radio group, Other enables and
 * focuses its box, Enter there never sends; Send stays off until the required questions are
 * answered; axe finds nothing; a second tab of the same conversation gets the answered card; a
 * reload keeps it. The card never shows question ids or option values.
 *
 * Needs a deployment whose agents announce the `ask_user` capability (AU-C); without it the
 * agent cannot ask and the spec skips. Spends one short model turn.
 */
const require = createRequire(import.meta.url);
const AXE = require.resolve("axe-core/axe.min.js");
const MOD = process.platform === "darwin" ? "Meta" : "Control";

const PROMPT = [
  "Call the ask_user tool now, once, with exactly these two questions and nothing else;",
  "do not ask in prose.",
  'Question 1: id "region_pick", kind "single", prompt "Which region?", allow_other true,',
  'options {value "opt_eu", label "EU", description "Frankfurt"} and {value "opt_us", label "US"}.',
  'Question 2: id "overwrite_ok", kind "yes_no", prompt "Overwrite the old report?".',
  "When the tool returns, reply with the single word DONE.",
].join(" ");

/** WCAG 2.1 A/AA violations inside `card`, by axe-core loaded into the page. */
async function axeViolations(page: Page, card: Locator): Promise<string[]> {
  await page.addScriptTag({ path: AXE });
  const handle = await card.elementHandle();
  return page.evaluate(async (el) => {
    const axe = (
      window as unknown as {
        axe: {
          run(
            el: Element,
            opts: unknown,
          ): Promise<{ violations: { id: string; help: string }[] }>;
        };
      }
    ).axe;
    const result = await axe.run(el as Element, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    });
    return result.violations.map((v) => `${v.id}: ${v.help}`);
  }, handle);
}

async function expectNoIdsOrValues(card: Locator): Promise<void> {
  const text = (await card.textContent()) ?? "";
  for (const hidden of ["region_pick", "overwrite_ok", "opt_eu", "opt_us"]) {
    expect(text).not.toContain(hidden);
  }
}

test("the agent's answer card: announce, keyboard, Other, Send, second tab, reload", async ({
  chat,
  page,
}) => {
  test.setTimeout(3 * RUN_TIMEOUT_MS);
  await chat.open();
  try {
    await chat.composer.click();
    await chat.send(PROMPT);
    const threadId = await chat.threadId();
    const waiting = page.locator('[data-kaiju-question="waiting"]');
    const appeared = await waiting
      .waitFor({ state: "visible", timeout: RUN_TIMEOUT_MS })
      .then(() => true)
      .catch(() => false);
    test.skip(!appeared, "the agents here do not have ask_user (AU-C's capability is off)");

    // Announced without moving the focus out of the message box (AU-14).
    await expect(page.locator("[data-kaiju-announcer]").first()).toContainText(
      "The agent asked you 2 questions",
    );
    await expect(chat.composer).toBeFocused();
    await expect(page.getByText("Waiting for your answer").first()).toBeVisible();

    // One fieldset per question, its prompt as legend; options by label and description only.
    await expect(waiting.locator("fieldset")).toHaveCount(2);
    await expect(waiting.locator("legend").first()).toContainText("Which region?");
    await expect(waiting.locator("legend").nth(1)).toContainText("Overwrite the old report?");
    await expect(waiting.getByText("Frankfurt")).toBeVisible();
    await expectNoIdsOrValues(waiting);
    const send = waiting.getByRole("button", { name: "Send answers" });
    await expect(send).toBeDisabled();
    expect(await axeViolations(page, waiting)).toEqual([]);

    // Mod+Alt+A from the message box jumps to the card's first control; arrows move in the group.
    await chat.composer.press(`${MOD}+Alt+KeyA`);
    const eu = waiting.getByRole("radio", { name: /EU/ });
    await expect(eu).toBeFocused();
    await page.keyboard.press("Space");
    await expect(eu).toBeChecked();
    await page.keyboard.press("ArrowDown");
    await expect(waiting.getByRole("radio", { name: "US" })).toBeChecked();

    // Other enables and focuses its box; Enter in it never sends the card.
    const otherBox = waiting.getByRole("textbox", { name: "Other answer for Which region?" });
    await expect(otherBox).toBeDisabled();
    await waiting.getByRole("radio", { name: "Other" }).check();
    await expect(otherBox).toBeEnabled();
    await expect(otherBox).toBeFocused();
    await otherBox.fill("APAC");
    await otherBox.press("Enter");
    await expect(waiting).toBeVisible();
    await expect(send).toBeDisabled();

    // A second tab of the same conversation shows the same waiting card.
    const other = await page.context().newPage();
    try {
      await other.goto(`/?thread=${threadId}`);
      const otherCard = other.locator("[data-kaiju-question]").last();
      await expect(otherCard).toHaveAttribute("data-kaiju-question", "waiting", {
        timeout: SHELL_TIMEOUT_MS,
      });

      await waiting.getByRole("radio", { name: "Yes" }).check();
      await expect(send).toBeEnabled();
      await send.click();
      const card = page.locator("[data-kaiju-question]").last();
      await expect(card.getByText("You answered.")).toBeVisible();
      await expect(card.getByText("Other: APAC")).toBeVisible();
      // The other tab gets the answered card from the stream, without controls.
      await expect(otherCard.getByText("You answered.")).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
      await expect(otherCard.getByRole("button")).toHaveCount(0);
    } finally {
      await other.close();
    }

    await chat.waitForIdle();
    await page.reload();
    const reloaded = page.locator("[data-kaiju-question]").last();
    await expect(reloaded.getByText("You answered.")).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(reloaded.getByText("Other: APAC")).toBeVisible();
    await expect(reloaded.getByRole("button")).toHaveCount(0);
    await expectNoIdsOrValues(reloaded);
  } finally {
    await chat.trashAll();
  }
});
