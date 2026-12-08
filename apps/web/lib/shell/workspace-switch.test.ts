// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { lastThreadHref } from "./last-thread";
import { addressAfterSwitch, latestThreadIn, openWorkspace } from "./workspace-switch";

const TEAM_B = "bbbbbbbb-0000-4000-8000-000000000002";
const OLD = "aaaaaaaa-0000-4000-8000-0000000000a1";
const UNPINNED = "cccccccc-0000-4000-8000-0000000000c1";
const PINNED = "cccccccc-0000-4000-8000-0000000000c2";

/** A list row as the server sends it (snake_case, KOBE-938): the client camelizes it. */
function summary(threadId: string, lastActivityAt: string) {
  return { thread_id: threadId, last_activity_at: lastActivityAt };
}

/** A server whose lists answer `unpinned` and `pinned` (newest first), recording the team sent. */
function server(
  unpinned: readonly object[],
  pinned: readonly object[],
  status = 200,
): { fetchFn: typeof fetch; teams: string[]; urls: string[] } {
  const teams: string[] = [];
  const urls: string[] = [];
  const fetchFn: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    urls.push(url);
    teams.push(new Headers(init.headers).get("x-kaiju-team") ?? "");
    if (status !== 200) return new Response(null, { status });
    const threads = url.startsWith("/v1/threads/pinned") ? pinned : unpinned;
    return Response.json({ threads, next_cursor: null });
  };
  return { fetchFn, teams, urls };
}

function fakeLocation(href: string) {
  return { href, replace: vi.fn<(url: string) => void>(), reload: vi.fn<() => void>() };
}

beforeEach(() => {
  sessionStorage.clear();
});

describe("latestThreadIn (KOBE-933)", () => {
  it("asks both own lists under the new team and picks the newest activity", async () => {
    const s = server(
      [summary(UNPINNED, "2026-12-01T10:00:00.000Z")],
      [summary(PINNED.toUpperCase(), "2026-12-02T10:00:00.000Z")],
    );
    expect(await latestThreadIn(TEAM_B, s.fetchFn)).toBe(PINNED);
    expect(s.teams).toEqual([TEAM_B, TEAM_B]);
    expect(s.urls.every((u) => u.includes("limit=1"))).toBe(true);
  });

  it("takes an unpinned thread newer than every pinned one", async () => {
    const s = server(
      [summary(UNPINNED, "2026-12-03T10:00:00.000Z")],
      [summary(PINNED, "2026-12-02T10:00:00.000Z")],
    );
    expect(await latestThreadIn(TEAM_B, s.fetchFn)).toBe(UNPINNED);
  });

  it("is undefined when the member has no conversation there", async () => {
    expect(await latestThreadIn(TEAM_B, server([], []).fetchFn)).toBeUndefined();
  });

  it("throws when a list fails", async () => {
    await expect(latestThreadIn(TEAM_B, server([], [], 500).fetchFn)).rejects.toThrow(/500/);
  });
});

describe("addressAfterSwitch (KOBE-933)", () => {
  it("replaces the old Workspace's thread on the chat", () => {
    expect(addressAfterSwitch(`https://k.test/?thread=${OLD}&x=1`, UNPINNED)).toBe(
      `https://k.test/?x=1&thread=${UNPINNED}`,
    );
  });

  it("drops the old thread for a new conversation", () => {
    expect(addressAfterSwitch(`https://k.test/?thread=${OLD}`, undefined)).toBe("https://k.test/");
  });

  it("drops a second pane's thread too (split conversations, SC-9)", () => {
    expect(addressAfterSwitch(`https://k.test/?thread=${OLD}&thread2=${PINNED}`, UNPINNED)).toBe(
      `https://k.test/?thread=${UNPINNED}`,
    );
    expect(addressAfterSwitch(`https://k.test/memory?thread2=${PINNED}`, UNPINNED)).toBe(
      "https://k.test/memory",
    );
  });

  it("names no thread under a panel or on a console", () => {
    expect(addressAfterSwitch("https://k.test/memory", UNPINNED)).toBe("https://k.test/memory");
    expect(addressAfterSwitch(`https://k.test/admin?thread=${OLD}`, UNPINNED)).toBe(
      "https://k.test/admin",
    );
  });
});

describe("openWorkspace (KOBE-933)", () => {
  it("loads the chat on the new Workspace's latest thread, never the old one", async () => {
    const loc = fakeLocation(`https://k.test/?thread=${OLD}`);
    const s = server([summary(UNPINNED, "2026-12-01T10:00:00.000Z")], []);
    await openWorkspace(TEAM_B, { fetchFn: s.fetchFn, location: loc });
    expect(loc.replace).toHaveBeenCalledWith(`https://k.test/?thread=${UNPINNED}`);
    expect(loc.reload).not.toHaveBeenCalled();
    // The panels and the consoles' way back return to it too.
    expect(lastThreadHref(TEAM_B)).toBe(`/?thread=${UNPINNED}`);
  });

  it("opens a new conversation when the Workspace has none, or the lists fail", async () => {
    for (const s of [server([], []), server([], [], 503)]) {
      sessionStorage.setItem(
        "kaiju.lastThread",
        JSON.stringify({ teamId: "aaaaaaaa-0000-4000-8000-000000000001", threadId: OLD }),
      );
      const loc = fakeLocation(`https://k.test/?thread=${OLD}`);
      await openWorkspace(TEAM_B, { fetchFn: s.fetchFn, location: loc });
      expect(loc.replace).toHaveBeenCalledWith("https://k.test/");
      expect(lastThreadHref(TEAM_B)).toBe("/");
      expect(sessionStorage.getItem("kaiju.lastThread")).toBeNull();
    }
  });

  it("reloads a console in place, remembering the thread for the way back", async () => {
    const loc = fakeLocation("https://k.test/admin");
    const s = server([summary(UNPINNED, "2026-12-01T10:00:00.000Z")], []);
    await openWorkspace(TEAM_B, { fetchFn: s.fetchFn, location: loc });
    expect(loc.reload).toHaveBeenCalledOnce();
    expect(loc.replace).not.toHaveBeenCalled();
    expect(lastThreadHref(TEAM_B)).toBe(`/?thread=${UNPINNED}`);
  });
});
