import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/chat.js";
import { SHELL_TIMEOUT_MS } from "./support/constants.js";

/**
 * KOBE-933: switching Workspace with a conversation open opens the member's latest conversation in
 * the Workspace switched to (never the old one's thread id, never "No thread with that id"), and a
 * `?thread=` that is not in the active Workspace opens a new conversation with a short notice.
 * Needs a member of at least two working Workspaces (skipped otherwise). Two empty threads are
 * made over the API (no model turn) and moved to Trash at the end; the original Workspace is made
 * active again. Spends no tokens.
 */
const NOT_FOUND_ERROR = "No thread with that id.";
const NOTICE = /That conversation is not in this Workspace/;

interface Team {
  readonly id: string;
  readonly name: string;
  readonly registry?: boolean;
  readonly state?: string;
}

async function myTeams(page: Page): Promise<{ activeTeamId: string | null; teams: Team[] }> {
  return page.evaluate(async () => (await fetch("/v1/me/teams")).json());
}

/** A request under `teamId` (which must be the session's active team for a change). */
async function inTeam(page: Page, teamId: string, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ({ teamId, method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers: {
          "x-kaiju-team": teamId,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: (await res.json().catch(() => null)) as unknown };
    },
    { teamId, method, path, body },
  );
}

async function makeActive(page: Page, teamId: string): Promise<void> {
  const ok = await page.evaluate(async (id) => {
    const res = await fetch("/v1/me/teams/active", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ teamId: id }),
    });
    window.localStorage.setItem("kaiju.lastTeamId", id);
    return res.ok;
  }, teamId);
  expect(ok).toBe(true);
}

async function emptyThread(page: Page, teamId: string, title: string): Promise<string> {
  const res = await inTeam(page, teamId, "POST", "/v1/threads", { title });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const body = res.json as { thread_id?: string; threadId?: string };
  const id = body.thread_id ?? body.threadId;
  if (!id) throw new Error(`no thread id in ${JSON.stringify(res.json)}`);
  return id;
}

const threadParam = (page: Page) => new URL(page.url()).searchParams.get("thread");

/** The rail's Workspace menu: picks `name` and waits for the page to load under it. */
async function switchTo(page: Page, line: Locator, name: string): Promise<void> {
  const nav = line.getByRole("navigation", { name: "Workspace" });
  await nav.getByRole("button").first().click();
  const list = page.getByRole("list", { name: "Your workspaces" });
  await expect(list).toBeVisible();
  const target = list.getByRole("button").filter({ hasText: name }).first();
  await Promise.all([page.waitForEvent("load", { timeout: SHELL_TIMEOUT_MS }), target.click()]);
  await expect(nav.getByRole("button").first()).toHaveAttribute("title", name, {
    timeout: SHELL_TIMEOUT_MS,
  });
}

test("switching Workspace opens its latest conversation, never the old thread (KOBE-933)", async ({
  chat,
  page,
}) => {
  await chat.open();
  const start = await myTeams(page);
  const working = start.teams.filter((t) => t.registry !== true && t.state !== "pending_deletion");
  const a = working.find((t) => t.id === start.activeTeamId);
  const b = working.find((t) => t.id !== a?.id);
  test.skip(a === undefined || b === undefined, "needs a member of two working Workspaces");
  if (a === undefined || b === undefined) return;

  const stamp = Date.now().toString(36);
  const made: { team: string; id: string }[] = [];
  const line = chat.railHeader;
  const title = page.locator("#kaiju-thread-title");
  try {
    // A conversation open in A.
    const inA = await emptyThread(page, a.id, `kobe-933 A ${stamp}`);
    made.push({ team: a.id, id: inA });
    await page.goto(`/?thread=${inA}`);
    await expect(title).toHaveText(`kobe-933 A ${stamp}`, { timeout: SHELL_TIMEOUT_MS });

    // Switch to B: A's thread does not come along, and no error.
    await switchTo(page, line, b.name);
    await expect(chat.composer).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    expect(threadParam(page)).not.toBe(inA);
    await expect(page.getByText(NOT_FOUND_ERROR)).toHaveCount(0);
    await expect(page.getByText(NOTICE)).toHaveCount(0);

    // A conversation in B, open; switching back to A opens A's latest (the one made above).
    const inB = await emptyThread(page, b.id, `kobe-933 B ${stamp}`);
    made.push({ team: b.id, id: inB });
    await page.goto(`/?thread=${inB}`);
    await expect(title).toHaveText(`kobe-933 B ${stamp}`, { timeout: SHELL_TIMEOUT_MS });
    await switchTo(page, line, a.name);
    await expect.poll(() => threadParam(page), { timeout: SHELL_TIMEOUT_MS }).toBe(inA);
    await expect(title).toHaveText(`kobe-933 A ${stamp}`, { timeout: SHELL_TIMEOUT_MS });
    await expect(page.getByText(NOT_FOUND_ERROR)).toHaveCount(0);

    // B's thread asked for in A: a new conversation with the notice, the address cleared.
    await page.goto(`/?thread=${inB}`);
    await expect(page.getByText(NOTICE)).toBeVisible({ timeout: SHELL_TIMEOUT_MS });
    await expect(page.getByText(NOT_FOUND_ERROR)).toHaveCount(0);
    await expect.poll(() => threadParam(page)).toBeNull();
    await expect(chat.composer).toBeEnabled();
  } finally {
    // Trash each thread under its own Workspace, then leave A active as it was.
    for (const team of [a.id, b.id]) {
      const mine = made.filter((m) => m.team === team);
      if (mine.length === 0) continue;
      await makeActive(page, team);
      for (const m of mine) await inTeam(page, team, "DELETE", `/v1/threads/${m.id}`);
    }
    await makeActive(page, a.id);
  }
});
