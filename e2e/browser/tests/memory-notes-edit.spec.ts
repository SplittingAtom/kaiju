import type { Page } from "@playwright/test";
import { expect, filesSection, sectionHeader, test } from "./support/chat.js";

/**
 * KOBE-1055 (spec docs/specs/memory-notes-view.md MN-3): a memory note opened from the Files
 * panel's Agent Notes section is the file editor over the memory API. Writes one personal note through
 * `/v1/memory`, opens it, edits it in Raw and saves (version 2); a save over a version written
 * meanwhile is refused with the changed-meanwhile notice and Keep mine saves it as a new version;
 * History restores version 1 as the newest; Delete shows Undo, which brings the note back;
 * closing the tab with unsaved changes asks first. Each
 * step is checked through `GET /v1/memory/:id`. Deletes the note at the end. No model tokens.
 * Run on gate1: `npx playwright test memory-notes-edit`.
 */
const TEAM_KEY = "kaiju.lastTeamId";
const FIRST = "# Packing list\n\n- passport\n";

interface Answer {
  readonly status: number;
  readonly json: { id?: string; content?: string; current_version?: number };
}

/** `/v1/memory` from the page (session cookie, CSRF Origin, the active team). */
async function memory(
  page: Page,
  method: "GET" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<Answer> {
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
      const json = res.status === 200 ? ((await res.json()) as Answer["json"]) : {};
      return { status: res.status, json };
    },
    { method, path, body, teamKey: TEAM_KEY },
  );
}

/** Closes the Workspace Rail's Agent Notes section if it is open. */
async function closeMemory(page: Page): Promise<void> {
  const header = sectionHeader(page, "Agent Notes").first();
  if ((await header.getAttribute("aria-expanded").catch(() => null)) === "true")
    await header.click();
}

test("Memory notes: edit, conflict and Keep mine, History restore, Delete and Undo in the note tab", async ({
  chat,
  page,
}) => {
  const folder = `kobe-1055-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const path = `${folder}/packing.md`;
  await chat.open();
  const written = await memory(page, "PUT", "/v1/memory", {
    scope: "user",
    path,
    content: FIRST,
  });
  expect(written.status).toBe(200);
  const id = written.json.id as string;
  const read = async () => (await memory(page, "GET", `/v1/memory/${id}`)).json;
  try {
    const files = filesSection(page);
    await files.getByRole("button", { name: "Refresh files" }).click();
    // My notes is in the Agent Notes section of the Workspace Rail (KOBE-1129).
    await chat.openSection("Agent Notes");
    const mine = files.getByRole("group", { name: "My notes" });
    await mine.getByRole("button", { name: folder, exact: true }).click();
    await mine.getByRole("button", { name: "Open note packing.md" }).click();
    const column = page.getByRole("region", { name: "packing.md" });
    await expect(column.getByRole("heading", { name: "Packing list" })).toBeVisible();
    await expect(column.getByRole("link", { name: "Edit in My memory" })).toBeVisible();

    // Raw: edit and save through the memory API at the version read.
    await column.getByRole("button", { name: "Raw", exact: true }).click();
    const editor = page.getByLabel("Edit packing.md");
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    // No Enter at the end: in a Markdown list Enter starts the next item ("- ").
    await page.keyboard.type("- charger");
    await expect(column.getByText("Unsaved changes.")).toBeVisible();
    await column.getByRole("button", { name: "Save", exact: true }).click();
    await expect(column.getByText("Saved as version 2.")).toBeVisible();
    expect(await read()).toMatchObject({ current_version: 2, content: `${FIRST}- charger` });

    // Another save meanwhile (version 3): this save is refused; Keep mine saves it as version 4.
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    // Enter continues the list: the next item's "- " is the editor's.
    await page.keyboard.press("Enter");
    await page.keyboard.type("socks");
    const other = await memory(page, "PUT", "/v1/memory", {
      scope: "user",
      path,
      content: "# Packing list\n\n- written elsewhere\n",
      expected_version: 2,
    });
    expect(other.status).toBe(200);
    await column.getByRole("button", { name: "Save", exact: true }).click();
    const notice = column.getByRole("alert").filter({ hasText: "nothing was saved" });
    await expect(notice).toBeVisible();
    await test.info().attach("memory-notes-edit-conflict.png", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await notice.getByRole("button", { name: "Keep mine" }).click();
    await expect(column.getByText("Saved as version 4.")).toBeVisible();
    expect(await read()).toMatchObject({
      current_version: 4,
      content: `${FIRST}- charger\n- socks`,
    });

    // History: restore version 1 as the newest version.
    await column.getByRole("button", { name: "History", exact: true }).click();
    await column.getByRole("button", { name: "Restore version 1" }).click();
    await expect(column.getByText("Restored version 1 as version 5.")).toBeVisible();
    expect(await read()).toMatchObject({ current_version: 5, content: FIRST });
    await column.getByRole("button", { name: "Close History" }).click();

    // Delete, then Undo brings the note back: a toast says so (KOBE-1115), the tab keeps Undo.
    await column.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(
      page.locator("[data-sonner-toast]", { hasText: "Deleted packing.md." }),
    ).toBeVisible();
    await expect(column.getByText("packing.md is deleted.")).toBeVisible();
    expect((await memory(page, "GET", `/v1/memory/${id}`)).status).toBe(404);
    await column.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(column.getByText("Restored version 5 as version 6.")).toBeVisible();
    expect(await read()).toMatchObject({ current_version: 6, content: FIRST });

    // Closing the tab with unsaved changes asks first: Cancel keeps it, OK discards.
    await column.getByRole("button", { name: "Raw", exact: true }).click();
    await editor.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("- never saved");
    // KOBE-1132 (CT-4): the tab says "unsaved" and shows a dot in the close icon's place.
    const unsaved = page.getByRole("tab", { name: "packing.md, unsaved" });
    await expect(unsaved).toBeVisible();
    await expect(
      unsaved.locator("xpath=ancestor::*[@data-kaiju-tab-card][1]").locator("[data-unsaved-dot]"),
    ).toBeVisible();
    const close = page.getByRole("button", { name: /^Close packing\.md/ });
    page.once("dialog", (dialog) => void dialog.dismiss());
    await close.click();
    await expect(page.getByRole("tab", { name: /packing\.md/ })).toBeVisible();
    await expect(column.getByText("Unsaved changes.")).toBeVisible();
    page.once("dialog", (dialog) => void dialog.accept());
    await close.click();
    await expect(page.getByRole("tab", { name: /packing\.md/ })).toHaveCount(0);
    expect(await read()).toMatchObject({ current_version: 6, content: FIRST });
  } finally {
    // The open sections are kept for the member: leave Memory closed for other specs.
    await closeMemory(page);
    expect((await memory(page, "DELETE", `/v1/memory/${id}`)).status).toBe(204);
  }
});
