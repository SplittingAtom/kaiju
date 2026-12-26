import type { Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { styleViolations, watchStyleViolations } from "./support/csp.js";

/**
 * KOBE-225 (CE23): Ctrl/Cmd+K opens the palette; an action runs from it (New conversation), a
 * thread opens by a word of it, chords run from the message box, and `?` opens the sheet with the
 * twelve shortcuts. KOBE-469: the modal's scroll-lock style is nonced (no style-src violation).
 */
test("the palette runs an action and opens a thread; ? lists twelve shortcuts", async ({
  chat,
  page,
}) => {
  await chat.open();
  await watchStyleViolations(page);
  const word = `zebra${Date.now()}`;
  const first = await chat.ask(`No tools. Reply with the single word ALPHA. (${word})`);

  const palette = page.getByRole("dialog", { name: "Command palette" });
  const field = palette.getByRole("combobox");

  // An action: New conversation leaves the thread for an empty draft.
  await page.locator("body").press("ControlOrMeta+k");
  await expect(palette).toBeVisible();
  await expect(field).toBeFocused();
  await field.pressSequentially("new conversation");
  // Not "New conversation in split" (KOBE-917): the plain action, named with its shortcut.
  await expect(palette.getByRole("option", { name: /^New conversation(,|$)/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await field.press("Enter");
  await expect(palette).toBeHidden();
  await expect.poll(() => new URL(page.url()).searchParams.get("thread")).toBeNull();

  // A thread, found by a word of it (the thread search), opens on Enter.
  await page.locator("body").press("ControlOrMeta+k");
  await field.pressSequentially(word);
  const threads = palette.getByRole("group", { name: "Threads" });
  await expect(threads.getByRole("option").first()).toBeVisible({ timeout: 15_000 });
  // No action has the word, so the first thread is the first option, highlighted.
  await expect(threads.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await field.press("Enter");
  await expect(palette).toBeHidden();
  await expect.poll(() => new URL(page.url()).searchParams.get("thread")).toBe(first);
  await expect(chat.answers.last()).toContainText("ALPHA");

  // Chords work from the message box, where the focus usually is: Mod+B folds the rail.
  const rail = page.locator('aside[aria-label="Workspace Rail"]');
  await chat.composer.focus();
  await chat.composer.press("ControlOrMeta+b");
  await expect(rail).toHaveAttribute("data-collapsed", "");
  await chat.composer.press("ControlOrMeta+b");
  await expect(rail).not.toHaveAttribute("data-collapsed", "");
  // Mod+[ goes to the previous conversation in the app, never Back in the browser.
  await chat.composer.press("ControlOrMeta+BracketLeft");
  await expect(page).toHaveURL(/\?thread=/);

  // The ? sheet lists the twelve, outside any text field.
  await chat.answers.last().click();
  await page.keyboard.press("?");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator("[data-kaiju-shortcut]")).toHaveCount(12);
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  expect(await styleViolations(page)).toEqual([]);
});

/** `/v1/memory` from the page (session cookie, CSRF Origin, the active team), as KOBE-1053's spec. */
async function memory(page: Page, method: "PUT" | "DELETE", path: string, body?: unknown) {
  return page.evaluate(
    async ({ method, path, body }) => {
      const team = window.localStorage.getItem("kaiju.lastTeamId");
      const headers: Record<string, string> = team ? { "x-kaiju-team": team } : {};
      if (body !== undefined) headers["content-type"] = "application/json";
      const res = await fetch(path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const json = res.status === 200 ? ((await res.json()) as { id?: string }) : {};
      return { status: res.status, id: json.id };
    },
    { method, path, body },
  );
}

/**
 * KOBE-1059 (spec memory-notes-view MN-9): the palette finds a personal note by its path and opens
 * it as a note tab beside the chat. Deletes the note at the end. No model tokens.
 */
test("the palette finds a memory note by its path and opens it", async ({ chat, page }) => {
  const name = `palette1059${Date.now().toString(36)}`;
  await chat.open();
  const written = await memory(page, "PUT", "/v1/memory", {
    scope: "user",
    path: `palette/${name}.md`,
    content: "# Palette note\n\nFound by its path.\n",
  });
  expect(written.status).toBe(200);
  try {
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await page.locator("body").press("ControlOrMeta+k");
    await palette.getByRole("combobox").pressSequentially(name);
    const notes = palette.getByRole("group", { name: "Notes" });
    await expect(notes.getByRole("option", { name: `${name}.md, My notes › palette` })).toBeVisible(
      { timeout: 15_000 },
    );
    await palette.getByRole("combobox").press("Enter");
    await expect(palette).toBeHidden();
    await expect(
      page.getByRole("tab", { name: new RegExp(`${name}\\.md`), selected: true }),
    ).toBeVisible();
    await expect(page.getByText("Found by its path.")).toBeVisible();
  } finally {
    expect((await memory(page, "DELETE", `/v1/memory/${written.id}`)).status).toBe(204);
  }
});
