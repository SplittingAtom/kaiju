import { expect, test } from "./support/chat.js";

/**
 * KOBE-892 ac-1, ac-4: the composer's model chooser is a listbox showing each model's logo beside
 * its name (bundled icons matched automatically, or the Site console's overrides), driven by the
 * keyboard as a native select was. Light and dark screenshots of the open list are attached.
 * Spends no model turn.
 */
const MODEL = { name: "Model for this conversation" } as const;

test("the model listbox shows logos and works from the keyboard", async ({ chat, page }) => {
  await chat.open();
  const selectors = await chat.selectors();
  const models = selectors.getByRole("combobox", MODEL);
  await expect(models).toBeVisible();
  // The chosen model's logo sits in the button, hidden from screen readers.
  const shown = models.locator("[data-model-logo]");
  await expect(shown).toHaveCount(1);
  await expect(shown).toHaveAttribute("aria-hidden", "true");
  const before = (await models.getAttribute("data-value")) ?? "";

  await models.focus();
  await page.keyboard.press("ArrowDown");
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  const options = listbox.getByRole("option");
  const count = await options.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
    await expect(options.nth(i).locator("[data-model-logo]")).toHaveCount(1);
  }
  // Every bundled icon or upload it shows has loaded (no broken images).
  const broken = await listbox
    .locator("img")
    .evaluateAll((imgs) => imgs.filter((i) => !(i as HTMLImageElement).naturalWidth).length);
  expect(broken).toBe(0);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    await test.info().attach(`model-listbox-${theme}.png`, {
      body: await listbox.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  }
  await page.evaluate(() => delete document.documentElement.dataset.theme);

  // Escape closes without choosing; the focus is back on the button.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Escape");
  await expect(listbox).toHaveCount(0);
  await expect(models).toBeFocused();
  await expect(models).toHaveAttribute("data-value", before);
});
