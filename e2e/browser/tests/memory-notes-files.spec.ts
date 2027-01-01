import type { Page } from "@playwright/test";
import { expect, filesSection, test } from "./support/chat.js";

/**
 * KOBE-1053 (spec docs/specs/memory-notes-view.md MN-1, MN-2): the Workspace Rail's Agent Notes section
 * (its own section since KOBE-1129).
 * Writes one personal note through `/v1/memory` (as the panel's own Save does), refreshes Files,
 * finds it under Memory › My notes in its folder, opens it as a tab in the artifact
 * column (Markdown rendered, named by its file), then on a phone opens it from the drawer as the
 * full-screen sheet and goes back. Deletes the note at the end. No model tokens.
 * Run on gate1: `npx playwright test memory-notes-files`.
 */
const TEAM_KEY = "kaiju.lastTeamId";
const PHONE = { width: 390, height: 844 } as const;

/** `/v1/memory` from the page (session cookie, CSRF Origin, the active team). */
async function memory(
  page: Page,
  method: "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<{ status: number; id?: string }> {
  return page.evaluate(
    async ({ method, path, body, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const headers: Record<string, string> = team ? { "x-kaiju-team": team } : {};
      if (body !== undefined) headers["content-type"] = "application/json";
      const res = await fetch(path, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const json = res.status === 200 ? ((await res.json()) as { id?: string }) : {};
      return { status: res.status, ...(json.id ? { id: json.id } : {}) };
    },
    { method, path, body, teamKey: TEAM_KEY },
  );
}

test("Memory in Files: My notes in folders, a note opens read-only beside the chat and as a phone sheet", async ({
  chat,
  page,
}) => {
  const folder = `kobe-1053-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await chat.open();
  const written = await memory(page, "PUT", "/v1/memory", {
    scope: "user",
    path: `${folder}/markets.md`,
    content: "# Christmas markets\n\n- Vienna, Rathausplatz\n",
  });
  expect(written.status).toBe(200);
  const id = written.id as string;
  try {
    const files = filesSection(page);
    await files.getByRole("button", { name: "Refresh files" }).click();
    // KOBE-1129 (WR-1): Memory is its own Workspace Rail section, after My Files.
    await chat.openSection("Agent Notes");
    const mine = files.getByRole("group", { name: "My notes" });
    await mine.getByRole("button", { name: folder, exact: true }).click();
    const row = mine.getByRole("button", { name: "Open note markets.md" });
    await row.click();

    const column = page.getByRole("region", { name: "markets.md" });
    await expect(column.getByRole("heading", { name: "Christmas markets" })).toBeVisible();
    await expect(column.getByText(`My notes · ${folder}/markets.md · version 1`)).toBeVisible();
    await expect(page.getByRole("tab", { name: /markets\.md/ })).toBeVisible();
    await expect(row).toHaveAttribute("aria-current", "true");
    await expect(column.getByRole("link", { name: "Edit in My memory" })).toHaveAttribute(
      "href",
      "/me/memory?tab=notes",
    );
    // KOBE-1055: the member's own note opens in the editor (Save waits for a change).
    await expect(column.getByRole("button", { name: "Save", exact: true })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await test.info().attach("memory-notes-files.png", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });

    // A phone: the note opens from the drawer's Agent Notes section as the full-screen sheet.
    await page.getByRole("tab", { name: /markets\.md/ }).focus();
    await page.keyboard.press("Escape");
    await page.setViewportSize(PHONE);
    await page.getByRole("button", { name: "Show the Workspace Rail" }).click();
    const drawer = page.getByRole("dialog", { name: "Workspace Rail" });
    // WR-10: one section at a time on a phone; Memory may not be the one open.
    await chat.openSection("Agent Notes");
    const phoneMine = drawer.getByRole("group", { name: "My notes" });
    await expect(phoneMine).toBeVisible();
    const phoneRow = phoneMine.getByRole("button", { name: "Open note markets.md" });
    if (!(await phoneRow.isVisible())) {
      await phoneMine.getByRole("button", { name: folder, exact: true }).click();
    }
    await phoneRow.click();
    const sheet = page.getByRole("dialog", { name: "markets.md" });
    await expect(sheet.getByRole("heading", { name: "Christmas markets" })).toBeVisible();
    await test.info().attach("memory-notes-files-phone.png", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await sheet.getByRole("button", { name: "Back to the conversation" }).click();
    await expect(sheet).toBeHidden();
  } finally {
    expect((await memory(page, "DELETE", `/v1/memory/${id}`)).status).toBe(204);
  }
});
