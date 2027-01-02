import { createHash } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import { RUN_TIMEOUT_MS, SHELL_TIMEOUT_MS } from "./constants.js";
import { pageApi, toolTurn } from "./gate5.js";
import type { Chat } from "./chat.js";

/** Helpers of the Shared Folders release checks (KOBE-1214): places, versions and the save card. */

/** A project or a shared folder, as the API answers one. */
export interface Place {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface Version {
  readonly seq: number;
  readonly message: string;
  readonly author_kind: string;
}

export const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Where a place is in a sandbox that has it. */
export const mountOf = (place: Place): string => `/workspace/projects/${place.slug}`;

export async function createPlace(page: Page, body: Record<string, unknown>): Promise<Place> {
  const made = await pageApi<Place>(page, "POST", "/v1/projects", body);
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json;
}

/** The versions, newest first. */
export async function versionsOf(page: Page, place: Place): Promise<readonly Version[]> {
  const path = `/v1/projects/${place.id}/commits`;
  const res = await pageApi<{ commits: Version[] }>(page, "GET", path);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.commits;
}

/** Path to content hash, as the place is now. */
export async function contentsOf(page: Page, place: Place): Promise<Record<string, string>> {
  const path = `/v1/projects/${place.id}/files`;
  const res = await pageApi<{ files: { path: string; sha256: string }[] }>(page, "GET", path);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return Object.fromEntries(res.json.files.map((f) => [f.path, f.sha256]));
}

/** A save as the editor sends it: the file's text over the version named. Returns the status. */
export async function saveText(
  page: Page,
  place: Place,
  path: string,
  text: string,
  base: string | null,
): Promise<number> {
  const upload = await page.evaluate(
    async ({ id, path, text }) => {
      const team = window.localStorage.getItem("kaiju.lastTeamId");
      const res = await fetch(`/v1/projects/${id}/uploads?path=${encodeURIComponent(path)}`, {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          ...(team ? { "x-kaiju-team": team } : {}),
        },
        body: new TextEncoder().encode(text),
      });
      return { status: res.status, json: (await res.json()) as Record<string, unknown> };
    },
    { id: place.id, path, text },
  );
  if (upload.status !== 201) return upload.status;
  const content = { from: "upload", ...upload.json };
  const change = { op: "put", path, base_sha256: base === null ? null : sha256(base), content };
  return (await pageApi(page, "POST", `/v1/projects/${place.id}/save`, { changes: [change] }))
    .status;
}

/** A file of the member's own My files, or null while it isn't there. */
export async function myFile(page: Page, path: string): Promise<string | null> {
  return page.evaluate(async (path) => {
    const team = window.localStorage.getItem("kaiju.lastTeamId");
    const res = await fetch(`/v1/workspace/file?path=${encodeURIComponent(path)}`, {
      headers: team ? { "x-kaiju-team": team } : {},
    });
    return res.ok ? res.text() : null;
  }, path);
}

/** Waits until the sandbox's push brought the file, with exactly this text. */
export async function expectMyFile(page: Page, path: string, text: string): Promise<void> {
  await expect.poll(() => myFile(page, path), { timeout: 2 * SHELL_TIMEOUT_MS }).toBe(text);
}

/** An instruction that makes the agent save one new file to `place`. */
export const saveTurn = (place: Place, path: string, from: string, message: string): string =>
  toolTurn("save_shared_files", { folder: mountOf(place), message, files: [{ path, from }] });

/**
 * The server's own words reached the agent, as the result of its call. Without this, "nothing was
 * saved" would also pass when the model never made the call.
 */
export async function expectAgentTold(page: Page, threadId: string, words: string): Promise<void> {
  const thread = encodeURIComponent(threadId);
  const said = async () => {
    let all = "";
    for (let after = 0, n = 0; n < 100; n += 1) {
      const res = await pageApi<{ entries?: unknown[]; next_entries_after?: number | null }>(
        page,
        "GET",
        `/v1/threads/${thread}/entries?after=${after}`,
      );
      all += JSON.stringify(res.json.entries ?? []);
      const next = Number(res.json.next_entries_after ?? Number.NaN);
      if (!Number.isFinite(next) || next <= after) break;
      after = next;
    }
    return all;
  };
  await expect.poll(said, { timeout: SHELL_TIMEOUT_MS }).toContain(words);
}

export const waitingCards = (page: Page): Locator =>
  page.locator('[data-kaiju-approval="pending"]');

/** The one card that waits; it names the place and the file. */
export async function saveCard(
  page: Page,
  kind: "shared folder" | "project",
  place: Place,
  path: string,
): Promise<Locator> {
  const cards = waitingCards(page);
  await expect(cards).toHaveCount(1, { timeout: RUN_TIMEOUT_MS });
  await expect(cards).toContainText(`Save 1 file to the ${kind} ${place.name}.`);
  const files = cards.getByRole("table", { name: "Files in this change" });
  await expect(files.getByRole("rowheader", { name: path, exact: true })).toBeVisible();
  return cards;
}

export const answer = (card: Locator, decision: "Allow" | "Deny"): Promise<void> =>
  card.getByRole("button", { name: decision, exact: true }).click();

/**
 * Waits for the run to end and denies every card on the way, so that a card the test did not expect
 * neither blocks it nor saves anything. Returns what the cards said.
 */
export async function denyUntilIdle(chat: Chat): Promise<readonly string[]> {
  const cards = waitingCards(chat.page);
  const said: string[] = [];
  const idle = async () => (await chat.steering.getAttribute("data-state")) === "idle";
  await expect(async () => {
    const card = cards.first();
    if (await card.isVisible()) {
      said.push(await card.innerText());
      await answer(card, "Deny");
    }
    expect((await cards.count()) === 0 && (await idle())).toBe(true);
  }).toPass({ timeout: RUN_TIMEOUT_MS, intervals: [1_000] });
  await chat.waitForIdle();
  return said;
}

/**
 * Removes a shared folder with its history: its files first, since only an empty one can be deleted.
 * Archived instead when that is refused (a legal hold, for example). Detach it before.
 */
export async function removeFolder(page: Page, folder: Place): Promise<void> {
  const url = `/v1/projects/${folder.id}`;
  await pageApi(page, "PATCH", url, { archived: false });
  await pageApi(page, "DELETE", `${url}/attach-to-new`);
  const files = Object.entries(await contentsOf(page, folder));
  if (files.length > 0) {
    const changes = files.map(([path, base_sha256]) => ({ op: "delete", path, base_sha256 }));
    await pageApi(page, "POST", `${url}/save`, { changes });
  }
  // Both steps have to name how the folder is used now (KOBE-1210).
  const use = await pageApi<{ revision?: string }>(page, "GET", `${url}/used-in`);
  const { revision } = use.json;
  const query = revision === undefined ? "" : `?confirmed_use=${encodeURIComponent(revision)}`;
  if ((await pageApi(page, "DELETE", url + query)).status === 204) return;
  const archived = await pageApi(page, "PATCH", url, {
    archived: true,
    ...(revision === undefined ? {} : { confirmed_use: revision }),
  });
  if (archived.status !== 200) console.warn(`could not remove ${folder.name}: ${archived.status}`);
}

/** Runs every clean-up step, newest first, whatever the others did. */
export async function cleanUp(steps: readonly (() => Promise<unknown>)[]): Promise<void> {
  for (const step of [...steps].reverse()) {
    await step().catch((e: unknown) => console.warn(`clean-up step failed: ${String(e)}`));
  }
}
