import { expect, test } from "./support/chat.js";
import { ALL_NOTES_SEEN } from "./support/constants.js";

/**
 * KOBE-1000 (WN-2, WN-3): after a build with release notes newer than the member's last seen, the
 * What's new dialog appears once after sign-in; Got it stores the newest note as seen and it does
 * not come back on the next load; the profile menu opens it again. Takes no model tokens. Leaves
 * the member's last seen release notes as every spec expects it (all seen).
 */
const PREFS = "/v1/me/preferences";
const OLD = "2000-01-01-browser-spec";
const QUIET_MS = 3_000;

test("What's new: once after a build, not again after Got it, reopened from the profile menu", async ({
  chat,
  page,
}) => {
  await chat.open();
  const put = (lastSeen: string) =>
    page.evaluate(
      async ({ path, lastSeen }) =>
        (
          await fetch(path, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              last_seen_release_member: lastSeen,
              last_seen_release_admin: lastSeen,
            }),
          })
        ).status,
      { path: PREFS, lastSeen },
    );
  const lastSeen = () =>
    page.evaluate(
      async (path) =>
        (
          (await (await fetch(path)).json()) as {
            preferences: { last_seen_release_member?: string };
          }
        ).preferences.last_seen_release_member,
      PREFS,
    );
  const dialog = page.getByRole("dialog", { name: /^What's new in (Kaiju|build \d{6}-\d{1,3})$/ });
  try {
    expect(await put(OLD)).toBe(200);
    await page.reload();
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(dialog.locator("[data-kaiju-release-note]").first()).toBeVisible();
    await expect(dialog.getByRole("link", { name: /^Learn more/ }).first()).toBeVisible();
    await dialog.getByRole("button", { name: "Got it" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(lastSeen).not.toBe(OLD);
    const newest = await lastSeen();
    expect(newest).toMatch(/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/);

    await page.reload();
    await expect(chat.composer).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(QUIET_MS);
    await expect(dialog).toBeHidden();

    await page.locator('[data-command="profile"]').click();
    await page.getByRole("button", { name: "What's new" }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    expect(await lastSeen()).toBe(newest);
  } finally {
    await put(ALL_NOTES_SEEN);
  }
});
