import type { Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { RUN_TIMEOUT_MS, SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi, toolTurn } from "./support/gate5.js";

/**
 * KOBE-1054 (spec docs/specs/memory-notes-view.md MN-4): Open links from the conversation to
 * memory notes.
 *
 * - The agent `remember`s a personal note: **Note saved** has **Open**, which opens the note's tab
 *   beside the chat; a `recall` of it lists the note with **Open** too. A run's notices show
 *   until the next run starts, so Undo is checked on a second note's chip, in its own turn: after
 *   **Undo** (the write created the note, so Undo deletes it) Open is disabled with the reason.
 * - In a throwaway project's conversation the agent `remember`s a project note: the approval card
 *   has **View note**, disabled for a new note ("A new note: nothing saved yet."); after Allow the
 *   card says **Saved note** and View note opens the saved version. Allow is the ordinary signed
 *   decision; View note posts nothing.
 *
 * Needs KAIJU_USER allowed to create projects and project notes on (Allow project notes), with
 * project `remember` asking for approval (the default). Deletes the project and any note left at
 * the end. A few short model turns (KAIJU_FAKE_MODEL=1 drives the tools with `tool:` lines).
 * Run on gate1: `npx playwright test memory-notes-links`.
 */
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface Doc {
  readonly id: string;
  readonly path: string;
}

async function notes(page: Page, query: string): Promise<Doc[]> {
  const res = await pageApi<{ docs?: Doc[] }>(page, "GET", `/v1/memory?${query}`);
  return res.json.docs ?? [];
}

test("Note saved and recall Open a note; Undo leaves Open disabled with the reason", async ({
  chat,
  page,
}) => {
  test.setTimeout(4 * RUN_TIMEOUT_MS);
  const folder = `kobe-1054-${uniq()}`;
  const path = `${folder}/links.md`;
  const undone = `${folder}/undone.md`;
  /** The Note saved chip of the latest run for `name` (a run's notices last until the next). */
  const chipOf = (name: string) =>
    page.locator("p", { hasText: "Note saved:" }).filter({ hasText: name }).last();
  await chat.open();
  try {
    await chat.ask(
      toolTurn("remember", { scope: "user", path, content: "# Open links\n\nFrom the chat.\n" }),
    );
    const chip = chipOf(path);
    await expect(chip).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const open = chip.getByRole("button", { name: `Open note ${path}` });
    await expect(open).toBeEnabled();
    await open.click();
    const column = page.getByRole("region", { name: "links.md" });
    await expect(column.getByRole("heading", { name: "Open links" })).toBeVisible();
    await expect(page.getByRole("tab", { name: /links\.md/ })).toBeVisible();

    await chat.ask(toolTurn("recall", { scope: "user", path }));
    const recalled = page.getByRole("group", { name: "Recalled notes" }).last();
    await expect(recalled.getByRole("button", { name: `Open note ${path}` })).toBeEnabled({
      timeout: SHELL_TIMEOUT_MS,
    });
    await test.info().attach("memory-notes-links.png", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });

    // Undo, on the chip of the run that saved the note.
    await chat.ask(toolTurn("remember", { scope: "user", path: undone, content: "# Undo me\n" }));
    const undoChip = chipOf(undone);
    await expect(undoChip).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const openUndone = undoChip.getByRole("button", { name: `Open note ${undone}` });
    await expect(openUndone).toBeEnabled();
    await undoChip.getByRole("button", { name: /Undo memory update/ }).click();
    await expect(undoChip.getByText("Undone.")).toBeVisible();
    await expect(openUndone).toBeDisabled();
    await expect(undoChip.getByText("Not in your notes: deleted, or not saved yet.")).toBeVisible();
  } finally {
    for (const doc of await notes(page, "scope=user")) {
      if (doc.path === path || doc.path === undone) {
        await pageApi(page, "DELETE", `/v1/memory/${doc.id}`);
      }
    }
  }
});

test("a project remember approval has View note: nothing yet for a new note, the saved version after Allow", async ({
  chat,
  page,
}) => {
  test.setTimeout(2 * RUN_TIMEOUT_MS);
  await chat.open();
  const made = await pageApi<{ id: string }>(page, "POST", "/v1/projects", {
    name: `KOBE-1054 ${uniq()}`,
  });
  expect(made.status).toBe(201);
  const projectId = made.json.id;
  const path = `kobe-1054/plan.md`;
  try {
    await page.goto(`/?project=${projectId}`);
    await expect(chat.composer).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await chat.send(
      toolTurn("remember", { scope: "project", path, content: "# Plan\n\nApproved text.\n" }),
    );
    const card = page.getByRole("group", { name: /Approval needed/ }).last();
    await expect(card).toBeVisible({ timeout: RUN_TIMEOUT_MS });
    const view = card.getByRole("button", { name: `View note ${path}` });
    await expect(view).toBeDisabled();
    await expect(card.getByText("A new note: nothing saved yet.")).toBeVisible();
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await chat.waitForIdle();

    const saved = page.getByText(`Saved note: ${path}`).last();
    await expect(saved).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    const after = page.getByRole("button", { name: `View note ${path}` }).last();
    await expect(after).toBeEnabled({ timeout: SHELL_TIMEOUT_MS });
    await after.click();
    const column = page.getByRole("region", { name: "plan.md" });
    // Exact: the column's title, plan.md, is a heading too.
    await expect(column.getByRole("heading", { name: "Plan", exact: true })).toBeVisible();
    await expect(column.getByText(`· ${path} · version 1`)).toBeVisible();
    await test.info().attach("memory-notes-links-approval.png", {
      body: await page.screenshot({ animations: "disabled" }),
      contentType: "image/png",
    });
  } finally {
    for (const doc of await notes(page, `scope=project&project_id=${projectId}`)) {
      await pageApi(page, "DELETE", `/v1/memory/${doc.id}`);
    }
    await pageApi(page, "DELETE", `/v1/projects/${projectId}`);
  }
});
