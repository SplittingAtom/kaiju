import type { Locator, Page } from "@playwright/test";
import { expect, test, filesSection } from "./support/chat.js";

/**
 * KOBE-913: the artifact column collapses to a strip on its left edge and the conversation to a
 * strip on the right edge. Opens a small file in the artifact column, collapses the conversation
 * (its button, then Mod+Shift+.) and checks the artifact column takes the width (beside the rail,
 * then the whole width with the rail collapsed too), collapses the artifact column
 * (Mod+Shift+,) and checks its strip with the tab's icon, that the choice is stored, and that
 * nothing collapses at 800 and 390 px. Screenshots of each layout in light and dark land in
 * test-results/. The collapsed conversation's glows (running, waiting, failed) need a run and are
 * pinned by the web component tests; this spec takes no model tokens. It puts the member's stored
 * preferences back as it found them and deletes its file.
 */
const TEAM_KEY = "kaiju.lastTeamId";
const THEME_COOKIE = "kaiju-theme";
const SLACK_PX = 1;

async function files(page: Page, method: "POST" | "DELETE", path: string): Promise<number> {
  return page.evaluate(
    async ({ method, path, teamKey }) => {
      const team = window.localStorage.getItem(teamKey);
      const headers: Record<string, string> = team ? { "x-kaiju-team": team } : {};
      if (method === "DELETE") {
        const q = encodeURIComponent(path);
        return (await fetch(`/v1/workspace/files?path=${q}`, { method, headers })).status;
      }
      const slash = path.lastIndexOf("/");
      const form = new FormData();
      form.set("path", path.slice(0, slash));
      form.set("file", new File(["# Notes\n"], path.slice(slash + 1), { type: "text/markdown" }));
      return (await fetch("/v1/workspace/files", { method, headers, body: form })).status;
    },
    { method, path, teamKey: TEAM_KEY },
  );
}

async function prefs(
  page: Page,
  method: "GET" | "PUT",
  body?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return page.evaluate(
    async ({ method, body }) => {
      const init: RequestInit =
        method === "PUT"
          ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : { method };
      const res = await fetch("/v1/me/preferences", init);
      return ((await res.json()) as { preferences: Record<string, unknown> }).preferences;
    },
    { method, body },
  );
}

const width = async (l: Locator) => (await l.boundingBox())?.width ?? 0;

async function expectWidth(l: Locator, px: number) {
  await expect.poll(() => width(l)).toBeGreaterThanOrEqual(px - SLACK_PX);
  await expect.poll(() => width(l)).toBeLessThanOrEqual(px + SLACK_PX);
}

test("collapsible columns: conversation and artifact strips, stored, narrow widths", async ({
  chat,
  page,
  context,
  baseURL,
}, testInfo) => {
  await chat.open();
  const before = await prefs(page, "GET");
  await prefs(page, "PUT", { collapsed_columns: {}, rail_collapsed: false, rail_width: null });
  await context.addCookies([{ name: THEME_COOKIE, value: "light", url: baseURL ?? "" }]);
  await page.reload();
  const column = page.locator('[data-shell-region="artifact"]');
  const conversation = page.locator('[data-shell-region="conversation"]');
  // Light, then dark with the bar's toggle (a reload would drop a new conversation's file tab).
  const shots = async (name: string) => {
    await page.screenshot({ path: testInfo.outputPath(`collapsible-${name}-light.png`) });
    await page.getByRole("button", { name: "Dark theme", exact: true }).first().click();
    await page.screenshot({ path: testInfo.outputPath(`collapsible-${name}-dark.png`) });
    // The bar's switch is one toggle named "Dark theme", pressed while dark (KOBE-282).
    await page.getByRole("button", { name: "Dark theme", exact: true }).first().click();
  };

  // Nothing in the artifact column: the conversation can't collapse.
  await expect(page.getByRole("button", { name: "Collapse the conversation" })).toHaveCount(0);

  const dir = `kobe-913-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  expect(await files(page, "POST", `${dir}/notes.md`)).toBe(201);
  try {
    const section = filesSection(page);
    await section.getByRole("button", { name: "Refresh files" }).click();
    const tree = section.getByRole("tree", { name: "My files" });
    await tree.getByRole("treeitem", { name: dir, exact: true }).click();
    await tree
      .getByRole("treeitem", { name: "notes.md", exact: true })
      // The row's tooltip is its path, then its size (KOBE-914): "<dir>/notes.md · 12 B".
      .and(page.locator(`[title="${dir}/notes.md"], [title^="${dir}/notes.md · "]`))
      .click();
    await expect(column).toBeVisible();

    // The conversation collapses to a 48 px strip; the column takes the rest beside the rail:
    // 1,280 − 2 × 16 gutters − 2 × 16 gaps − 280 − 48.
    await page.getByRole("button", { name: "Collapse the conversation" }).click();
    await expectWidth(conversation, 48);
    await expectWidth(column, 888);
    const strip = conversation.getByRole("button", { name: /^Conversation collapsed/ });
    await expect(strip).toBeVisible();
    await expect
      .poll(async () => (await prefs(page, "GET"))["collapsed_columns"])
      .toEqual({
        wide: { artifact: false, conversation: true },
      });
    await shots("conversation");

    // The whole width with the rail collapsed too: 1,280 − 32 − 32 − 48 − 48.
    await page.keyboard.press("ControlOrMeta+b");
    await expectWidth(column, 1120);
    await shots("conversation-rail");
    await page.keyboard.press("ControlOrMeta+b");

    // The strip expands it again.
    await strip.click();
    await expect(page.locator("#kaiju-chat-main")).toBeVisible();
    expect(await width(conversation)).toBeGreaterThanOrEqual(400 - SLACK_PX);

    // Mod+Shift+, collapses the artifact column to its strip, with the tab's icon.
    await chat.composer.focus();
    await chat.composer.press("ControlOrMeta+Shift+Comma");
    await expectWidth(column, 48);
    await expect(column.getByRole("button", { name: "Expand the artifact column" })).toBeVisible();
    await expect(column.getByRole("button", { name: "notes.md" })).toBeVisible();
    await shots("artifact");
    // Mod+Shift+. collapses the conversation instead: never both.
    await chat.composer.press("ControlOrMeta+Shift+Period");
    await expectWidth(conversation, 48);
    await page.keyboard.press("ControlOrMeta+Shift+Period");
    await expect(page.locator("#kaiju-chat-main")).toBeVisible();

    // Below 820 px nothing collapses: the column is a sheet, then the drawer layout.
    await page.keyboard.press("ControlOrMeta+Shift+Period");
    await expectWidth(conversation, 48);
    for (const w of [800, 390]) {
      await page.setViewportSize({ width: w, height: 800 });
      await expect(page.locator("#kaiju-chat-main")).toBeVisible();
      await expect(page.locator("[data-conversation-strip]")).toHaveCount(0);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await expectWidth(conversation, 48);
  } finally {
    await context.clearCookies({ name: THEME_COOKIE });
    expect(await files(page, "DELETE", dir)).toBe(204);
    await prefs(page, "PUT", {
      collapsed_columns: before["collapsed_columns"] ?? {},
      rail_collapsed: before["rail_collapsed"] ?? false,
      rail_width: before["rail_width"] ?? null,
    });
  }
});
