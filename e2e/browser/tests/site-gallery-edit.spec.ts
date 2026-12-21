import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-494: a site admin (KAIJU_USER, the gate1 Owner) edits a gallery agent in the Site Console.
 * The Agents page's Site tab (the gallery list since KOBE-570) → Edit opens the shared agent
 * editor (KOBE-1031); the spec adds a marker to the system prompt (Instructions), saves the draft (the agent is now Customized), publishes a new version, sees the
 * Customized badge in the list, and checks that a fork made now copies the new version. At the end
 * it deletes the fork and resets the agent to the repository definition (asked first), which
 * publishes the repository definition again. Publishing goes through the Orbit dialog's Publish
 * anyway (KOBE-1033) when the site asks for an Orbit run. Spends no model tokens. Run on gate1:
 * `npx playwright test site-gallery-edit`.
 */
/** The gallery list: the Agents page's Site tab (KOBE-570); the editor stays in the console. */
const GALLERY = "/agents?tab=site";
const EDITOR = "/admin/site/gallery";
const AGENT = process.env["KAIJU_GALLERY_AGENT"] ?? "Kaiju";
const TEAM_KEY = "kaiju.lastTeamId";

async function openGallery(page: Page): Promise<void> {
  await page.goto(GALLERY);
  await expect(panelOf(page).getByRole("heading", { level: 1, name: "Agents" })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
}

/** Forks the gallery agent into a personal agent through the API; returns its id and prompt. */
async function forkAgent(page: Page, id: string): Promise<{ id: string; prompt: string }> {
  return page.evaluate(
    async ({ id, teamKey }) => {
      const res = await fetch(`/v1/agents/${encodeURIComponent(id)}/fork`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-kaiju-team": window.localStorage.getItem(teamKey) ?? "",
        },
        body: JSON.stringify({ scope: "personal" }),
      });
      const body = (await res.json()) as { agent: { id: string; prompt: string } };
      return { id: body.agent.id, prompt: body.agent.prompt };
    },
    { id, teamKey: TEAM_KEY },
  );
}

async function deleteAgent(page: Page, id: string): Promise<void> {
  await page.evaluate(
    async ({ id, teamKey }) => {
      await fetch(`/v1/agents/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-kaiju-team": window.localStorage.getItem(teamKey) ?? "" },
      });
    },
    { id, teamKey: TEAM_KEY },
  );
}

test("a site admin edits a gallery agent, publishes it and resets it to the repository", async ({
  page,
}) => {
  const marker = `KOBE-494 e2e ${Date.now()}`;
  const panel = panelOf(page);
  let forkId: string | null = null;

  await openGallery(page);
  // Gallery agents are tiles since KOBE-891: the tile's name link opens the gallery editor.
  await panel
    .getByRole("link", { name: `${AGENT} (open the gallery editor)`, exact: true })
    .click();
  await expect(panel.getByRole("heading", { level: 1, name: AGENT })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  const agentId = decodeURIComponent(new URL(page.url()).pathname.split("/").pop() ?? "");
  // The shared agent editor's sections (KOBE-1031).
  for (const name of ["Overview", "Instructions", "Capabilities", "Test", "History"]) {
    await expect(panel.getByRole("tab", { name, exact: true })).toBeVisible();
  }
  await panel.getByRole("tab", { name: "Instructions", exact: true }).click();

  try {
    const prompt = panel.getByLabel("System prompt");
    const before = await prompt.inputValue();
    await prompt.fill(`${before}\n\n${marker}`);
    await panel.getByRole("button", { name: "Save draft", exact: true }).click();
    await expect(panel.getByText("Draft saved.")).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(panel.getByText("Customized", { exact: true })).toBeVisible();

    await panel.getByRole("button", { name: "Publish…", exact: true }).click();
    const ask = page.getByRole("alertdialog", { name: `Publish ${AGENT} to every team?` });
    await ask.getByRole("button", { name: "Publish", exact: true }).click();
    // A gallery version needs a passing Orbit run (KOBE-1033, Agent builder 5.9): the Orbit
    // dialog opens, and the site admin publishes anyway with a reason (this spec is not about Orbit).
    const published = panel.getByText(/^Published v\d+\.$/);
    const orbit = page.getByRole("dialog", { name: `Orbit safety check for ${AGENT}` });
    await expect(published.or(orbit)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    if (await orbit.isVisible()) {
      const anyway = orbit.getByRole("form", { name: "Publish anyway" });
      await anyway
        .getByLabel("Or publish anyway: reason")
        .fill("KOBE-494 gallery edit spec: not an Orbit check");
      await anyway.getByRole("button", { name: "Publish anyway", exact: true }).click();
    }
    await expect(published).toBeVisible({ timeout: SHELL_TIMEOUT_MS });

    // The list shows it Customized.
    await openGallery(page);
    // Gallery agents are tiles (KOBE-891), named by their heading.
    const tile = panel.getByRole("article", { name: new RegExp(`^${AGENT}\\b`) });
    await expect(tile.getByText("Customized", { exact: true })).toBeVisible();

    // A team forking it now gets the new version.
    const fork = await forkAgent(page, agentId);
    forkId = fork.id;
    expect(fork.prompt).toContain(marker);
  } finally {
    if (forkId) await deleteAgent(page, forkId);
    // Restore: Reset to repository, asked first, from the editor.
    await page.goto(`${EDITOR}/${encodeURIComponent(agentId)}`);
    const reset = panel.getByRole("button", { name: `Reset to repository (${AGENT})` });
    await expect(reset).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await reset.click();
    const confirm = page.getByRole("alertdialog", {
      name: `Reset ${AGENT} to the repository definition?`,
    });
    await confirm.getByRole("button", { name: "Reset to repository", exact: true }).click();
    await expect(panel.getByText("Customized", { exact: true })).toBeHidden({
      timeout: SHELL_TIMEOUT_MS,
    });
    await expect(panel.getByLabel("System prompt")).not.toHaveValue(new RegExp(marker));
  }
});
