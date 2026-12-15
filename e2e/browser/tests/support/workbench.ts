import type { Page } from "@playwright/test";
import { panelOf } from "./panel.js";

/**
 * Starts a blank skill draft from the Workbench (KOBE-999): the + beside "Drafts (N)" opens New
 * draft in a side panel; Start a draft makes the draft and opens its editor.
 */
export async function startBlankDraft(page: Page, name: string): Promise<void> {
  await page.goto("/me/skills?tab=workbench");
  // The heading's + comes first; an empty list also has a labelled New draft button.
  await panelOf(page).getByRole("button", { name: "New draft" }).first().click();
  const side = page.getByRole("dialog", { name: "New draft" });
  await side.getByLabel("Skill name").fill(name);
  await side.getByRole("button", { name: "Start a draft" }).click();
}
