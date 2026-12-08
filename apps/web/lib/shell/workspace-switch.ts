/**
 * Switching Workspace (KOBE-933): the chat opens the member's most recently active conversation
 * in the Workspace switched to, else a new one, and never carries a thread id across Workspaces
 * (the old `?thread=` answered 404 `thread_not_found` under the new team).
 *
 * "Most recently active" is the server's (any tab, any device): the newest of the member's own
 * live threads by last activity, `GET /v1/threads` (unpinned, unarchived, every folder) and
 * `GET /v1/threads/pinned` (every folder), one row each. Archived threads, Trash and others'
 * shared threads are left out: they are not the member's current work.
 */
import { camelizeKeys } from "../api/casing";
import type { ThreadPage, ThreadSummary } from "../chat/types";
import { teamHeaders } from "../teams";
import { rememberLastThread } from "./last-thread";

const THREAD_PARAM = "thread";
const THREAD2_PARAM = "thread2";

async function newestOf(
  url: string,
  teamId: string,
  fetchFn: typeof fetch,
): Promise<ThreadSummary | undefined> {
  const res = await fetchFn(url, { headers: teamHeaders(teamId) });
  if (!res.ok) throw new Error(`Could not list conversations (HTTP ${res.status}).`);
  // The lists answer snake_case (`thread_id`, `last_activity_at`): camelize as every client
  // read does (lib/api/casing), else no thread is ever found (KOBE-938).
  const page = camelizeKeys(await res.json()) as Partial<ThreadPage>;
  return page.threads?.[0];
}

/**
 * The member's most recently active conversation in `teamId` (the active team), or undefined
 * when there is none. Throws when either list fails; the caller then opens a new conversation.
 */
export async function latestThreadIn(
  teamId: string,
  fetchFn: typeof fetch = fetch,
): Promise<string | undefined> {
  const [unpinned, pinned] = await Promise.all([
    newestOf("/v1/threads?limit=1", teamId, fetchFn),
    newestOf("/v1/threads/pinned?limit=1", teamId, fetchFn),
  ]);
  const newest = [unpinned, pinned]
    .filter((t): t is ThreadSummary => t !== undefined)
    .sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt))[0];
  return newest?.threadId.toLowerCase();
}

/**
 * The address to load after a switch: `href` without the old thread; on the chat (`/`) with the
 * Workspace's latest one instead. Under a panel or on a console the address names no thread (the
 * workspace under a panel and the consoles' way back read the remembered one).
 */
export function addressAfterSwitch(href: string, threadId: string | undefined): string {
  const url = new URL(href);
  url.searchParams.delete(THREAD_PARAM);
  // A second pane's thread (split conversations, SC-9) is the old Workspace's too.
  url.searchParams.delete(THREAD2_PARAM);
  if (url.pathname === "/" && threadId !== undefined) url.searchParams.set(THREAD_PARAM, threadId);
  return url.toString();
}

export interface SwitchNavigation {
  readonly fetchFn?: typeof fetch;
  readonly location?: Pick<Location, "href" | "replace" | "reload">;
}

/**
 * After the server made `teamId` active: finds its latest conversation (a failed read opens a new
 * one), remembers it as this tab's thread of that team (the panels and consoles return to it),
 * and loads the page again on the address without the old thread. `replace`, so Back does not
 * lead to the old Workspace's thread under the new one.
 */
export async function openWorkspace(
  teamId: string,
  { fetchFn = fetch, location = window.location }: SwitchNavigation = {},
): Promise<void> {
  const latest = await latestThreadIn(teamId, fetchFn).catch(() => undefined);
  rememberLastThread(teamId, latest);
  const next = addressAfterSwitch(location.href, latest);
  // The same address (a console, no thread): a plain reload; `replace` might only move to a hash.
  if (next === new URL(location.href).toString()) location.reload();
  else location.replace(next);
}
