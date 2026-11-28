import { expect, test, type Page } from "@playwright/test";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";
import { panelOf } from "./support/panel.js";

/**
 * KOBE-850 (AO-1): "Needs your attention" on the console homes, against a real deployment.
 * `KAIJU_USER` must be a Team admin of the active team and the site Owner or an Admin (the gate1
 * Owner is both).
 *
 * Workspace home: the spec uploads a new team skill version (a bare SKILL.md, which always waits
 * for the team's review), sees the "Skill versions to review" card count it, with the same count
 * as the review queue, and follows its Review link to the queue that lists the skill. Site home:
 * the Skill Registry card shows the Registry queue's open count (submitted and in review) and
 * links to it; a Registry submission needs a full eval scorecard first, so the spec reads the
 * queue rather than adding to it. Every card's count matches the endpoint's.
 *
 * Counts are cached for 15 s server-side, so the checks poll with reloads. At the end the spec
 * rejects its own version (team skill versions cannot be deleted). No model tokens. Run on gate1:
 * `npx playwright test admin-attention`.
 */
const STAMP = Date.now().toString(36);
const SKILL = `e2e-attention-${STAMP}`;
const TEAM_KEY = "kaiju.lastTeamId";
const AREA = "Needs your attention";
const POLL = { timeout: 60_000, intervals: [2_000, 5_000] };

const skillMd = [
  "---",
  `name: ${SKILL}`,
  `description: Totals the ${SKILL} sales CSV by region. Use when asked for a regional total.`,
  "---",
  `# ${SKILL}`,
  "",
  "Read the CSV with pandas and total the `amount` column by region.",
  "",
].join("\n");

interface Queue {
  readonly kind: string;
  readonly count: number | null;
  readonly href: string | null;
  readonly error?: true;
}

/** A GET from the signed-in page, with the active team's header. */
async function getJson<T>(page: Page, url: string): Promise<{ status: number; body: T }> {
  return page.evaluate(
    async ({ url, teamKey }) => {
      const res = await fetch(url, {
        headers: { "x-kaiju-team": window.localStorage.getItem(teamKey) ?? "" },
      });
      return { status: res.status, body: (await res.json()) as T };
    },
    { url, teamKey: TEAM_KEY },
  );
}

async function upload(page: Page): Promise<{ skillId: string; version: number }> {
  const res = await page.evaluate(
    async ({ md, teamKey }) => {
      const r = await fetch("/v1/skills?scope=team", {
        method: "POST",
        headers: {
          "content-type": "text/markdown",
          "x-kaiju-team": window.localStorage.getItem(teamKey) ?? "",
        },
        body: md,
      });
      return { status: r.status, body: (await r.json()) as Record<string, unknown> };
    },
    { md: skillMd, teamKey: TEAM_KEY },
  );
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const body = res.body as { skill: { id: string }; version: { version: number } };
  return { skillId: body.skill.id, version: body.version.version };
}

async function reject(page: Page, skillId: string, version: number): Promise<void> {
  await page.evaluate(
    async ({ skillId, version, teamKey }) => {
      await fetch(
        `/v1/team/skill-review/${encodeURIComponent(skillId)}/versions/${String(version)}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-kaiju-team": window.localStorage.getItem(teamKey) ?? "",
          },
          body: JSON.stringify({ decision: "rejected", note: "KOBE-850 browser spec" }),
        },
      );
    },
    { skillId, version, teamKey: TEAM_KEY },
  );
}

/** The card for `label` as the page shows it ("<label>: <count>"), or null when absent. */
async function cardCount(page: Page, label: string): Promise<number | null> {
  const area = panelOf(page).getByRole("region", { name: AREA });
  const card = area.getByRole("listitem", { name: new RegExp(`^${label}: \\d+$`) });
  if ((await card.count()) === 0) return null;
  const name = (await card.getAttribute("aria-label")) ?? "";
  return Number(name.slice(name.lastIndexOf(":") + 1));
}

/** Every card the page shows matches the endpoint's non-empty queues, count for count. */
async function expectCardsMatch(page: Page, url: string): Promise<void> {
  const { status, body } = await getJson<{ queues: Queue[] }>(page, url);
  expect(status).toBe(200);
  const waiting = body.queues.filter((q) => q.error === true || (q.count ?? 0) > 0);
  const area = panelOf(page).getByRole("region", { name: AREA });
  if (waiting.length === 0) {
    await expect(area.getByText(/All clear/)).toBeVisible();
    return;
  }
  await expect(area.getByRole("listitem")).toHaveCount(waiting.length);
  for (const q of waiting) {
    if (q.href !== null) await expect(area.locator(`a[href="${q.href}"]`).first()).toBeVisible();
  }
}

test("console homes count what needs attention and link to each review page", async ({ page }) => {
  await page.goto("/admin/team");
  await expect(panelOf(page).getByRole("region", { name: AREA })).toBeVisible({
    timeout: SHELL_TIMEOUT_MS,
  });
  const made = await upload(page);
  try {
    // Workspace home: the new version waits for review and is counted like the queue counts it.
    await expect
      .poll(async () => {
        await page.reload();
        await expect(panelOf(page).getByRole("region", { name: AREA })).toBeVisible({
          timeout: SHELL_TIMEOUT_MS,
        });
        const queue = await getJson<{ reviews: unknown[] }>(page, "/v1/team/skill-review");
        const shown = await cardCount(page, "Skill versions to review");
        return shown !== null && shown === queue.body.reviews.length;
      }, POLL)
      .toBe(true);
    await expectCardsMatch(page, "/v1/team/attention");
    const card = panelOf(page)
      .getByRole("region", { name: AREA })
      .getByRole("listitem", { name: /^Skill versions to review: / });
    await expect(card).toContainText(/oldest .+/);
    await card.getByRole("link", { name: /Review/ }).click();
    await expect(page).toHaveURL(/\/admin\/team\/skill-review$/);
    await expect(panelOf(page).getByText(SKILL).first()).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });

    // Site home: the Registry card is the Registry queue's open count, linked to it.
    await page.goto("/admin/site");
    await expect(panelOf(page).getByRole("region", { name: AREA })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
    const registry = await getJson<{ items: unknown[] }>(page, "/v1/site/skills/registry");
    expect(registry.status).toBe(200);
    await expect
      .poll(async () => {
        await page.reload();
        await expect(panelOf(page).getByRole("region", { name: AREA })).toBeVisible({
          timeout: SHELL_TIMEOUT_MS,
        });
        return (await cardCount(page, "Skill Registry submissions to review")) ?? 0;
      }, POLL)
      .toBe(registry.body.items.length);
    await expectCardsMatch(page, "/v1/site/attention");
    if (registry.body.items.length > 0) {
      await panelOf(page)
        .getByRole("listitem", { name: /^Skill Registry submissions to review: / })
        .getByRole("link", { name: /Review/ })
        .click();
      await expect(page).toHaveURL(/\/admin\/site\/skill-review$/);
    }
    // The section links stay below the area.
    await page.goto("/admin/site");
    await expect(panelOf(page).getByRole("region", { name: "People" })).toBeVisible({
      timeout: SHELL_TIMEOUT_MS,
    });
  } finally {
    await page.goto("/admin/team");
    await reject(page, made.skillId, made.version);
  }
});
