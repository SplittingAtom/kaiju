import type { Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { pageApi } from "./support/gate5.js";
import { openByAgent } from "./support/agent-apps.js";

/**
 * KOBE-531 ac-9 (spec MA3 as amended 2026-10-31): with an app placed in the artifact column by a
 * site admin, the agent's call of its opening tool opens the app's tab in the artifact column at
 * once and its tool card in the conversation is one line (its header, KOBE-976) that brings the
 * tab forward. (Card apps have no manual launcher since KOBE-975: the + menu's Apps is gone.)
 *
 * Signed in as the owner (site admin), it sets the app's placement through the admin API
 * (`PUT /v1/site/connectors/{id}/templates/placement`) and puts the previous one back in
 * `finally`. The app is `KAIJU_PLACEMENT_APP` (its title in `GET /v1/team/apps`; default "Lake
 * Query", gate1's Catalyst app). Without it the spec skips, unless `KAIJU_REQUIRE_APP=1`. One turn
 * that calls the app's opening tool; it leaves a new thread behind.
 */
const TITLE = process.env["KAIJU_PLACEMENT_APP"] ?? "Lake Query";

interface App {
  readonly appId: string;
  readonly connectorId: string;
  readonly connectorName: string;
  readonly title: string;
  readonly uri: string;
  readonly tool: string;
  readonly placement?: string;
}

async function theApp(page: Page): Promise<App | undefined> {
  const listed = await pageApi<{ apps?: App[] }>(page, "GET", "/v1/team/apps");
  expect(listed.status).toBe(200);
  return (listed.json.apps ?? []).find((a) => a.title === TITLE);
}

function place(page: Page, app: App, placement: string) {
  return pageApi(page, "PUT", `/v1/site/connectors/${app.connectorId}/templates/placement`, {
    uri: app.uri,
    placement,
  });
}

test("an app placed in the artifact column opens there when the agent calls its tool; its card is the stub", async ({
  chat,
  page,
}) => {
  await chat.open();
  const app = await theApp(page);
  if (process.env["KAIJU_REQUIRE_APP"] === "1") {
    expect(app, `KAIJU_REQUIRE_APP=1: the member needs the ${TITLE} app`).toBeDefined();
  }
  test.skip(app === undefined, `${TITLE} is not live for this member in the active team.`);
  if (!app) return;
  const previous = app.placement ?? "chat";
  expect((await place(page, app, "artifacts")).status).toBe(200);
  try {
    // A fresh page reads the apps list (and their placement) again.
    await chat.open();
    await openByAgent(chat, app);

    const tabs = page.getByRole("tablist", { name: "Open artifacts" });
    await expect(tabs.getByRole("tab", { name: app.title, selected: true })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const frameTitle = `${app.title} (app from ${app.connectorName})`;
    await expect(page.getByRole("tabpanel").locator(`iframe[title="${frameTitle}"]`)).toHaveCount(
      1,
      { timeout: SHELL_TIMEOUT_MS },
    );
    // The tool call's card (a section holding the app's card), not a launched card.
    const card = page.locator("section", { has: page.locator("[data-kaiju-app-card]") }).last();
    // One line (KOBE-976): the header, a button that says it is open in the side column.
    await expect(card.getByRole("button", { name: /open in the side column/i })).toBeVisible();
    await expect(card.getByText("Opened in the side column")).toHaveCount(0);
    await expect(card.locator("[data-kaiju-app-placeholder]")).toHaveCount(0);
    // One live frame for the card: the column's, none in the conversation.
    await expect(chat.list.locator(`iframe[title="${frameTitle}"]`)).toHaveCount(0);
  } finally {
    expect((await place(page, app, previous)).status).toBe(200);
  }
});
