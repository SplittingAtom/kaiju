import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-1003 (CS-C, spec smart-starters 7.6 ac-7): context-aware starters on gate1. In a new,
 * empty conversation the owner attaches a small CSV from the composer: the chips under
 * "Suggested for your attachments" appear at once (template stage), then the model stage replaces
 * their text in place; a chip fills the message box and sends nothing; "Hide suggestions" brings
 * the usual chips back (and My settings turns them on again at the end, whatever happens).
 * The model stage is one short call on the Workspace's default model (unpriced on gate1), charged
 * to the member. Attaching a table through a picker needs a picker app with an attach-object
 * hint, which gate1 does not have, so that half of ac-7 stays with the server tests (CS-A).
 */
const HEADING = "Suggested for your attachments";
const CSV = "month,region,revenue\n2026-01,north,1200\n2026-02,north,1350\n2026-01,south,900\n";
/** The model stage waits 600 ms, then one short call (spec: about 2 s, a slow gate1 model more). */
const MODEL_STAGE_TIMEOUT_MS = 45_000;

const context = (page: Page): Locator => page.locator("[data-kaiju-context-starters]");
const chipButtons = (page: Page): Locator => context(page).getByRole("list").getByRole("button");

async function labels(page: Page): Promise<string[]> {
  return (await chipButtons(page).allInnerTexts()).map((t) => t.trim());
}

/** My settings: the member's own switch, set to the wanted state and saved. */
async function setShown(page: Page, shown: boolean): Promise<void> {
  await page.goto("/me/settings");
  const toggle = page.getByRole("checkbox", { name: "Show suggestions for my attachments" });
  await expect(toggle).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  if ((await toggle.isChecked()) === shown) return;
  await toggle.setChecked(shown);
  await page.getByRole("button", { name: "Save suggestions for attachments", exact: true }).click();
  await expect(toggle).toBeChecked({ checked: shown });
}

test("context starters: template chips, model chips, a chip fills the box, hide brings the usual ones back", async ({
  chat,
  page,
}) => {
  await setShown(page, true);
  try {
    await chat.open();
    // What the member sees with nothing attached (agent starters, Smart Starters: maybe none).
    expect(await context(page).count()).toBe(0);
    const usual = page.locator("[data-kaiju-smart-starters], [aria-label='Conversation starters']");
    const usualBefore = await usual.count();

    await page.getByLabel("Choose files to attach").setInputFiles({
      name: "sales_2026.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(CSV),
    });

    // Template stage: the heading and at least one chip, built from the name and columns.
    await expect(context(page).getByRole("heading", { name: HEADING })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(chipButtons(page).first()).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const first = await labels(page);
    expect(first.length).toBeGreaterThanOrEqual(1);
    expect(first.length).toBeLessThanOrEqual(4);
    // The other starters step aside while these are shown.
    expect(await usual.count()).toBe(0);

    // Model stage: the chips take the same places with new text.
    await expect
      .poll(async () => (await labels(page)).join("\n") !== first.join("\n"), {
        timeout: MODEL_STAGE_TIMEOUT_MS,
        intervals: [1_000],
      })
      .toBe(true);
    const second = await labels(page);
    expect(second.length).toBeGreaterThanOrEqual(1);
    expect(second.length).toBeLessThanOrEqual(4);

    // A chip fills the message box and moves the focus there; nothing is sent.
    await chipButtons(page).first().click();
    await expect
      .poll(async () => (await chat.composer.inputValue()).trim().length)
      .toBeGreaterThan(0);
    await expect(chat.composer).toBeFocused();
    expect(await chat.answers.count()).toBe(0);
    expect(new URL(page.url()).searchParams.has("thread")).toBe(false);

    // Emptying the box brings the chips back while the file is attached.
    await chat.composer.fill("");
    await expect(chipButtons(page).first()).toBeVisible();

    // Hide suggestions: they go, the file stays, the usual chips return.
    await context(page).getByRole("button", { name: "Hide suggestions", exact: true }).click();
    await expect(context(page)).toHaveCount(0);
    await expect(page.getByText("sales_2026.csv").first()).toBeVisible();
    await expect.poll(() => usual.count()).toBe(usualBefore);
  } finally {
    // The hide is saved per member: put it back so other specs and runs see the default.
    await setShown(page, true);
  }
});
