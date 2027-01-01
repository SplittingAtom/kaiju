import type { Page } from "@playwright/test";
import { expect, filesSection, sectionHeader, test } from "./support/chat.js";

/**
 * KOBE-1056 (spec docs/specs/memory-notes-view.md MN-6 B): Copy to My files on a memory note.
 * Writes one personal note through `/v1/memory`, copies it from its tab into My files (checked
 * through `GET /v1/workspace/file`), copies again and is asked before replacing (Keep it leaves
 * the file, Replace writes the note over it), and copies from the note's ⋯ menu in the Files
 * panel's Agent Notes section; the note stays at version 1 throughout. Deletes the note and the file at
 * the end. No model tokens. Run on gate1: `npx playwright test memory-notes-copy`.
 */
const TEAM_KEY = "kaiju.lastTeamId";
const NOTE = "# Reading list\n\n- Dune\n";

/** A call from the page (session cookie, CSRF Origin, the active team); text body or JSON. */
async function call(
  page: Page,
  method: "GET" | "PUT" | "DELETE",
  path: string,
  body?: string | object,
): Promise<{ status: number; text: string }> {
  return page.evaluate(
    async ({ method, path, body, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const headers: Record<string, string> = team ? { "x-kaiju-team": team } : {};
      if (typeof body === "object") headers["content-type"] = "application/json";
      if (typeof body === "string") headers["content-type"] = "text/plain; charset=utf-8";
      const res = await fetch(path, {
        method,
        headers,
        ...(body === undefined
          ? {}
          : { body: typeof body === "string" ? body : JSON.stringify(body) }),
      });
      return { status: res.status, text: await res.text() };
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

test("Memory notes: Copy to My files from the tab and the Agent Notes section, asking before replacing", async ({
  chat,
  page,
}) => {
  const stem = `kobe-1056-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const name = `${stem}.md`;
  await chat.open();
  const written = await call(page, "PUT", "/v1/memory", {
    scope: "user",
    path: `${stem}/${name}`,
    content: NOTE,
  });
  expect(written.status).toBe(200);
  const id = (JSON.parse(written.text) as { id: string }).id;
  const fileText = async () =>
    (await call(page, "GET", `/v1/workspace/file?path=${encodeURIComponent(name)}`)).text;
  const noteVersion = async () =>
    (JSON.parse((await call(page, "GET", `/v1/memory/${id}`)).text) as { current_version: number })
      .current_version;
  const copied = `Copied to My files as ${name}. The note is unchanged.`;
  try {
    const files = filesSection(page);
    await files.getByRole("button", { name: "Refresh files" }).click();
    // My notes is in the Agent Notes section of the Workspace Rail (KOBE-1129).
    await chat.openSection("Agent Notes");
    const mine = files.getByRole("group", { name: "My notes" });
    await mine.getByRole("button", { name: stem, exact: true }).click();
    await mine.getByRole("button", { name: `Open note ${name}` }).click();
    const column = page.getByRole("region", { name });
    await expect(column.getByRole("heading", { name: "Reading list" })).toBeVisible();

    // From the tab: a new file named after the note.
    await column.getByRole("button", { name: "Copy to My files" }).click();
    await expect(column.getByText(copied)).toBeVisible();
    expect(await fileText()).toBe(NOTE);
    await column.getByRole("button", { name: "Close", exact: true }).click();

    // Again, over a file changed meanwhile: asked first; Keep it leaves it, Replace copies over.
    const at = encodeURIComponent(name);
    expect((await call(page, "DELETE", `/v1/workspace/files?path=${at}`)).status).toBeLessThan(300);
    expect((await call(page, "PUT", `/v1/workspace/file?path=${at}`, "mine\n")).status).toBe(200);
    await column.getByRole("button", { name: "Copy to My files" }).click();
    const ask = column.getByRole("alertdialog");
    await expect(ask).toContainText(`My files already has ${name}. Replace it with this note?`);
    await test.info().attach("memory-notes-copy-ask.png", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
    await ask.getByRole("button", { name: "Keep it" }).click();
    await expect(ask).toHaveCount(0);
    expect(await fileText()).toBe("mine\n");
    await column.getByRole("button", { name: "Copy to My files" }).click();
    await column.getByRole("alertdialog").getByRole("button", { name: "Replace" }).click();
    await expect(column.getByText(copied)).toBeVisible();
    expect(await fileText()).toBe(NOTE);

    // From the note's ⋯ menu in the Agent Notes section.
    await mine.getByRole("button", { name: `Actions for note ${name}` }).click();
    await page.getByRole("menuitem", { name: "Copy to My files" }).click();
    await expect(files.getByRole("alertdialog")).toContainText(`My files already has ${name}.`);
    await files.getByRole("button", { name: "Keep it" }).click();
    expect(await noteVersion()).toBe(1);
  } finally {
    // The open sections are kept for the member: leave Memory closed for other specs.
    await closeMemory(page);
    expect((await call(page, "DELETE", `/v1/memory/${id}`)).status).toBe(204);
    await call(page, "DELETE", `/v1/workspace/files?path=${encodeURIComponent(name)}`);
  }
});
