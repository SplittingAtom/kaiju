import type { FrameLocator, Locator, Page, Request } from "@playwright/test";
import { expect, sectionHeader, sectionPanel, test, type Chat } from "../support/chat.js";
import { RUN_TIMEOUT_MS } from "../support/constants.js";
import { pageApi } from "../support/gate5.js";

/**
 * KOBE-460 (spec MA3 as amended 2026-10-20), KOBE-1129 (WR-4): a picker app live in its own
 * Workspace Rail section, in a real Chromium against a deployment. The member opens the app's
 * section, chooses a table in it, and the composer shows the text; nothing is sent and nothing is
 * written to a thread. The rail widens to at least 400 px while an app section is open and comes
 * back to the member's width when it closes (the frame unloads); the open section is kept across
 * a reload; the collapsed strip's app icon and a phone's drawer still work.
 *
 * On the gate install the picker is the Catalyst connector's "Lakehouse Picker". The app and its
 * path come from the environment (the repository is public; nothing here names a host):
 * `KAIJU_APPS_CONNECTOR` (the connector's name), `KAIJU_APPS_PICKER` (the picker's title; default:
 * the connector's first app named "…Picker…"), `KAIJU_APPS_PICKER_PATH` (the items to click, comma
 * separated, the last one a table; default `KAIJU_APPS_PATH`), `KAIJU_APPS_ITEM_ROLE` (their ARIA
 * role), `KAIJU_APPS_PICKER_USE_LABEL` (a button to press after the table, if the picker has one)
 * and `KAIJU_APPS_PICKER_TEXT` (text the composer then contains; default: the table's name).
 * Without a live picker for the member (k3d's test server has none) the file skips.
 */
const CONNECTOR_SET = (process.env["KAIJU_APPS_CONNECTOR"] ?? "") !== "";
const CONNECTOR = CONNECTOR_SET ? (process.env["KAIJU_APPS_CONNECTOR"] as string) : "e2e-apps";
const TITLE = process.env["KAIJU_APPS_PICKER"];
const PATH = (
  process.env["KAIJU_APPS_PICKER_PATH"] ??
  process.env["KAIJU_APPS_PATH"] ??
  "c,c.n,c.n.t"
)
  .split(",")
  .map((s) => s.trim());
const ITEM_ROLE = (process.env["KAIJU_APPS_ITEM_ROLE"] ?? "button") as
  "button" | "treeitem" | "link";
const USE_LABEL = process.env["KAIJU_APPS_PICKER_USE_LABEL"] ?? "";
const TEXT = process.env["KAIJU_APPS_PICKER_TEXT"] ?? PATH.at(-1) ?? "";
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const PICKER_PX = 400;

interface App {
  readonly appId: string;
  readonly connectorName: string;
  readonly title: string;
}

async function thePicker(page: Page): Promise<App | undefined> {
  const listed = await pageApi<{ apps?: App[] }>(page, "GET", "/v1/team/apps");
  return (listed.json.apps ?? []).find(
    (a) =>
      a.connectorName === CONNECTOR &&
      (TITLE === undefined ? /picker/i.test(a.title) : a.title === TITLE),
  );
}

/** Opens the chat and finds the picker; skips the test where the member has none. */
async function openWithPicker(chat: Chat, page: Page): Promise<App> {
  await chat.open();
  const picker = await thePicker(page);
  test.skip(
    picker === undefined,
    CONNECTOR_SET
      ? `SKIPPED: no live picker app of connector "${CONNECTOR}" for this member`
      : 'SKIPPED: KAIJU_APPS_CONNECTOR is not set (the default "e2e-apps" has no picker); ' +
          "set it to the connector that offers the picker (gate1: catalyst_2)",
  );
  return picker as App;
}

/** The app's section in the Workspace Rail (header and panel). */
const appPanel = (page: Page, app: App) => sectionPanel(page, `app:${app.appId}`);
const appHeader = (page: Page, app: App) => sectionHeader(page, app.title).first();
const frameOf = (page: Page, app: App): FrameLocator =>
  appPanel(page, app).frameLocator(`iframe[title="${app.title} (app from ${app.connectorName})"]`);
const railWidth = async (page: Page) =>
  (await page.locator("#kaiju-workspace-rail").boundingBox())?.width ?? 0;

/** The open sections are stored per member per Workspace: leave the app closed for other specs. */
async function closeApps(page: Page): Promise<void> {
  await pageApi(page, "PUT", "/v1/team/workspace-rail", {
    open: ["projects", "my-files"],
    sizes: {},
  });
}

function watchSends(page: Page): () => number {
  const sent: Request[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && /\/v1\/threads(\/[^/]+\/(messages|app-cards))?$/.test(r.url())) {
      sent.push(r);
    }
  });
  return () => sent.length;
}

async function openApp(page: Page, chat: Chat, app: App): Promise<FrameLocator> {
  await chat.openSection(app.title);
  const frame = frameOf(page, app);
  await expect(frame.getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true })).toBeVisible({
    timeout: RUN_TIMEOUT_MS,
  });
  return frame;
}

async function pickTable(frame: FrameLocator): Promise<void> {
  for (const name of PATH) await frame.getByRole(ITEM_ROLE, { name, exact: true }).click();
  if (USE_LABEL !== "") await frame.getByRole("button", { name: USE_LABEL }).click();
}

async function noPageScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => ({
    x: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    y: document.documentElement.scrollHeight - document.documentElement.clientHeight,
  }));
  expect(overflow).toEqual({ x: 0, y: 0 });
}

test.afterEach(async ({ page }) => {
  await closeApps(page).catch(() => undefined);
});

test("open the app's section, choose a table: the composer shows the text and nothing is sent", async ({
  chat,
  page,
}) => {
  await page.setViewportSize(WIDE);
  const app = await openWithPicker(chat, page);
  const sends = watchSends(page);
  const own = await railWidth(page);
  // Closed: no frame at all (WR-4: closed apps cost nothing).
  await expect(appPanel(page, app).locator("iframe")).toHaveCount(0);

  const frame = await openApp(page, chat, app);
  await expect.poll(() => railWidth(page)).toBeGreaterThanOrEqual(Math.max(own, PICKER_PX) - 1);
  await noPageScroll(page);
  await pickTable(frame);
  await expect(chat.composer).toHaveValue(new RegExp(TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await expect(page.locator("[data-kaiju-app-insert-from]")).toContainText(`From ${app.title}`);
  await page.waitForTimeout(1_000);
  expect(sends(), "no thread was created and nothing was sent").toBe(0);

  // Closing the section unloads the frame and the member's own width comes back.
  await appHeader(page, app).click();
  await expect(appPanel(page, app).locator("iframe")).toHaveCount(0);
  await expect.poll(() => railWidth(page)).toBeLessThanOrEqual(own + 1);
});

test("the open section is kept; the collapsed strip's app icon opens it again", async ({
  chat,
  page,
}) => {
  await page.setViewportSize(WIDE);
  const app = await openWithPicker(chat, page);
  await openApp(page, chat, app);
  await page.reload();
  await expect(chat.composer).toBeVisible({ timeout: RUN_TIMEOUT_MS });
  await expect(appHeader(page, app)).toHaveAttribute("aria-expanded", "true", {
    timeout: RUN_TIMEOUT_MS,
  });
  await expect(
    frameOf(page, app).getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true }),
  ).toBeVisible({ timeout: RUN_TIMEOUT_MS });

  await chat.railHeader.getByRole("button", { name: "Collapse the Workspace Rail" }).click();
  await expect.poll(() => railWidth(page)).toBeLessThan(100);
  // Collapsed: the frame is removed like a closed section's.
  await expect(appPanel(page, app).locator("iframe")).toHaveCount(0);
  await page.getByRole("button", { name: `Show ${app.title}` }).click();
  await expect(appHeader(page, app)).toBeFocused();
  await expect.poll(() => railWidth(page)).toBeGreaterThanOrEqual(PICKER_PX - 1);
  await expect(
    frameOf(page, app).getByRole(ITEM_ROLE, { name: PATH[0] ?? "", exact: true }),
  ).toBeVisible({ timeout: RUN_TIMEOUT_MS });
});

test("a phone: the app runs in the drawer, one section open, and fills the draft", async ({
  chat,
  page,
}) => {
  const app = await openWithPicker(chat, page);
  await page.setViewportSize(PHONE);
  await page.getByRole("button", { name: "Show the Workspace Rail" }).click();
  const drawer: Locator = page.getByRole("dialog", { name: "Workspace Rail" });
  await expect(drawer).toBeVisible();
  const frame = await openApp(page, chat, app);
  // WR-10: opening it closed the others.
  await expect(drawer.locator("[data-kaiju-section][data-open]")).toHaveCount(1);
  const box = await drawer.boundingBox();
  expect(box?.width ?? 0).toBeLessThanOrEqual(PHONE.width);
  await noPageScroll(page);
  await pickTable(frame);
  // The focus is inside the app's frame now, where the page can't hear Escape: close the drawer
  // the way a phone user does.
  await drawer.getByRole("button", { name: "Close the Workspace Rail" }).click();
  await expect(drawer).toHaveCount(0);
  await expect(chat.composer).toHaveValue(new RegExp(TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});
