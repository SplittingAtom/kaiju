import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-1020 (Skills over MCP MS-E, docs/specs/mcp-skills.md §5, §6, §9): a connector that ships
 * two skills, one of which changes between refreshes. `KAIJU_USER` is a Site admin and a Team
 * admin of the active Workspace. The server is the fixture `e2e/lib/fake-skills-mcp.cjs`:
 *
 *   KAIJU_SKILLS_URL      its MCP URL as mcp-proxy reaches it (`http://<host>:<port>/mcp`)
 *   KAIJU_SKILLS_FIXTURE  its base URL as this runner reaches it (`/_drift`, `/_reset`)
 *   KAIJU_SKILLS_CONNECTOR  the connector's name (default `e2e-skills`); registered if missing
 *
 * Without the first two it skips. Flow: Re-probe lists both skills, open the review of `e2e-beta`
 * (the one that changes) and approve it, see it in the Catalog under the connector filter with its
 * Copy to Workbench action (which opens a draft), change the fixture, Re-probe, and see the
 * change held for review while the approved version stays in the Catalog. Spends no model tokens.
 * Run on gate1: `npx playwright test connector-skills`.
 */
const URL_ = process.env["KAIJU_SKILLS_URL"];
const FIXTURE = process.env["KAIJU_SKILLS_FIXTURE"];
const NAME = process.env["KAIJU_SKILLS_CONNECTOR"] ?? "e2e-skills";

test.skip(!URL_ || !FIXTURE, "Set KAIJU_SKILLS_URL and KAIJU_SKILLS_FIXTURE (the fixture server).");
test.describe.configure({ mode: "serial" });

async function apiJson(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ([m, p, b]) => {
      const res = await fetch(p as string, {
        method: m as string,
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        ...(b === undefined ? {} : { body: JSON.stringify(b) }),
      });
      return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
    },
    [method, path, body],
  );
}

async function reprobe(page: Page) {
  const panel = panelOf(page);
  const button = panel.getByRole("button", { name: `Re-probe ${NAME}` });
  await expect(button).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/refresh"),
    );
    await button.click();
    const res = await answer;
    // 409 "changed": the probe worked and found something to review (new or changed skills).
    if (res.status() === 200) return;
    if (res.status() === 409 && ((await res.json()) as { code?: string }).code === "changed")
      return;
    await page.waitForTimeout(5_000);
  }
  throw new Error("Re-probe never succeeded");
}

async function openReview(page: Page) {
  const panel = panelOf(page);
  await panel
    .getByRole("button", { name: new RegExp(`^(Review tools|Apps) of ${NAME}(,|$)`) })
    .click();
  const skills = page.getByRole("region", { name: "Skills", exact: true });
  await expect(skills).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  return skills;
}

test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage({ storageState: ".auth/user.json" });
  await page.request.get(`${FIXTURE}/_reset`);
  await page.goto("/admin/site/connectors");
  const listed = await apiJson(page, "GET", "/v1/site/connectors");
  const connectors = (listed.json as { connectors?: { name: string }[] } | null)?.connectors ?? [];
  if (!connectors.some((c) => c.name === NAME)) {
    const made = await apiJson(page, "POST", "/v1/site/connectors", { name: NAME, url: URL_ });
    expect(made.status).toBe(201);
  }
  await page.close();
});

test("Re-probe lists both skills; review and approve the one that changes", async ({ page }) => {
  await page.goto("/admin/site/connectors");
  await reprobe(page);
  const skills = await openReview(page);
  await expect(skills.getByRole("article", { name: "e2e-alpha" })).toBeVisible();
  // The list shows only skills awaiting a decision: on a rerun e2e-beta is already approved
  // (and absent) unless the fixture changed it since.
  const beta = skills.getByRole("article", { name: "e2e-beta" });
  const open = beta.getByRole("button", { name: /^Open review/ });
  if ((await beta.count()) > 0 && (await open.isVisible())) {
    await open.click();
    await beta.getByRole("button", { name: /^Approve/ }).click();
    await expect(page.getByText(/^Approved .*e2e-beta as /)).toBeVisible();
  }
});

test("the Catalog shows it under From connector, with Copy to Workbench", async ({ page }) => {
  await page.goto("/me/skills?tab=catalog");
  await page.getByLabel("From connector").selectOption({ label: NAME });
  const link = page.getByRole("link", { name: /e2e-beta/ });
  await expect(link).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
  await expect(page.getByRole("link", { name: /e2e-alpha/ })).toHaveCount(0);
  await link.click();
  await expect(page.getByText(`From connector ${NAME}`).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /^Install/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Copy to Workbench" }).click();
  await expect(page).toHaveURL(/\/me\/skills\/drafts\//, { timeout: SHELL_TIMEOUT_MS });
});

test("a changed skill is held for review while the approved version keeps serving", async ({
  page,
}) => {
  const drift = await page.request.get(`${FIXTURE}/_drift`);
  expect(drift.ok()).toBe(true);
  await page.goto("/admin/site/connectors");
  await reprobe(page);
  const skills = await openReview(page);
  const beta = skills.getByRole("article", { name: "e2e-beta" });
  await expect(beta.getByRole("heading", { name: /\(changed\)$/ })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await expect(beta.getByRole("button", { name: /^Open review/ })).toBeVisible();
  // The Catalog still has the approved version.
  await page.goto("/me/skills?tab=catalog");
  await page.getByLabel("From connector").selectOption({ label: NAME });
  await expect(page.getByRole("link", { name: /e2e-beta/ })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  await page.request.get(`${FIXTURE}/_reset`);
});
