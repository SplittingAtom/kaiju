import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { BAD_MEMORY_CURSORS } from "../testing/bad-memory-cursors.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-667: Workspace proposals (KOBE-397) page past 50: the curators' queue (pending, oldest
 * first) and a member's own (newest first) take an opaque `cursor` and answer `next_cursor`,
 * read inside the Workspace's `withTeam()` like before.
 */
let h: Harness;
const team = randomUUID();
const otherTeam = randomUUID();
const ids = { admin: "", member: "", outsider: "" };
type Who = keyof typeof ids;
const as = {} as Record<Who, TestBrowser>;
const BASE = "/v1/memory/proposals";
type Page = {
  proposals: { id: string; state: string; created_at: string }[];
  next_cursor: string | null;
};

beforeAll(async () => {
  h = await openHarness();
  for (const who of Object.keys(ids) as Who[]) ids[who] = await h.createUser(`${who}@mpg.test`);
  await h.admin.query(
    `INSERT INTO teams (id, slug, name) VALUES ($1, 'mpg-a', 'Paging A'), ($2, 'mpg-b', 'B')`,
    [team, otherTeam],
  );
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES
       ($1, $2, 'team_admin'), ($1, $3, 'member'), ($4, $5, 'team_admin')`,
    [team, ids.admin, ids.member, otherTeam, ids.outsider],
  );
  for (const who of Object.keys(ids) as Who[]) {
    as[who] = await h.signIn(`${who}@mpg.test`);
    const active = who === "outsider" ? otherTeam : team;
    await as[who].put("/v1/me/teams/active", { teamId: active });
    as[who].team = active;
  }
  // 70 pending and 45 decided by the member (several per second: the id breaks ties), 2 pending
  // by the admin, 3 pending in another Workspace.
  const insert = (select: string, params: unknown[]) =>
    h.admin.query(
      `INSERT INTO memory_proposals (team_id, source, statement, kind, state, proposer_id,
         decided_by, decided_at, reason, created_at) ${select}`,
      params,
    );
  const ago = `now() - (g / 3) * interval '1 second'`;
  await insert(
    `SELECT $1::uuid, 'item', 'Pending ' || g, 'fact', 'pending', $2::uuid, NULL, NULL, NULL, ${ago}
       FROM generate_series(1, 70) g`,
    [team, ids.member],
  );
  await insert(
    `SELECT $1::uuid, 'item', 'Decided ' || g, 'fact', 'rejected', $2::uuid, $3::uuid, now(), 'no',
            ${ago} FROM generate_series(1, 45) g`,
    [team, ids.member, ids.admin],
  );
  await insert(
    `SELECT $1::uuid, 'item', 'Admin ' || g, 'fact', 'pending', $2::uuid, NULL, NULL, NULL, now()
       FROM generate_series(1, 2) g`,
    [team, ids.admin],
  );
  await insert(
    `SELECT $1::uuid, 'item', 'Elsewhere ' || g, 'fact', 'pending', $2::uuid, NULL, NULL, NULL,
            now() FROM generate_series(1, 3) g`,
    [otherTeam, ids.outsider],
  );
});

afterAll(async () => {
  await h?.close();
});

async function allPages(who: TestBrowser, path: string): Promise<Page["proposals"]> {
  const out: Page["proposals"] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10; i++) {
    const sep = path.includes("?") ? "&" : "?";
    const r = await who.get(`${path}${cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ""}`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const page = r.json as Page;
    expect(page.proposals.length).toBeLessThanOrEqual(50);
    out.push(...page.proposals);
    cursor = page.next_cursor;
    if (cursor === null) return out;
  }
  throw new Error("more pages than expected");
}

const times = (ps: Page["proposals"]) => ps.map((p) => Date.parse(p.created_at));

describe("Workspace proposals page past 50 (KOBE-667)", () => {
  it("pages the curators' queue oldest first without gaps or repeats", async () => {
    const first = (await as.admin.get(BASE)).json as Page;
    expect(first.proposals).toHaveLength(50);
    expect(first.next_cursor).toEqual(expect.any(String));
    const queue = await allPages(as.admin, BASE);
    expect(queue).toHaveLength(72);
    expect(new Set(queue.map((p) => p.id)).size).toBe(72);
    expect(queue.every((p) => p.state === "pending")).toBe(true);
    expect(times(queue)).toEqual([...times(queue)].sort((a, b) => a - b));
  });

  it("pages a member's own newest first, and only theirs", async () => {
    const mine = await allPages(as.member, `${BASE}/mine`);
    expect(mine).toHaveLength(115);
    expect(new Set(mine.map((p) => p.id)).size).toBe(115);
    expect(times(mine)).toEqual([...times(mine)].sort((a, b) => b - a));
    expect(await allPages(as.admin, `${BASE}/mine`)).toHaveLength(2);
    expect(await allPages(as.outsider, BASE)).toHaveLength(3);
  });

  it("refuses a cursor it did not hand out, an oversized one, and unknown parameters", async () => {
    expect((await as.admin.get(`${BASE}?cursor=bogus`)).status).toBe(400);
    expect((await as.member.get(`${BASE}/mine?cursor=${"x".repeat(600)}`)).status).toBe(400);
    expect((await as.member.get(`${BASE}/mine?limit=500`)).status).toBe(400);
  });

  it("answers a crafted cursor with 400 invalid_request, never 500 (KOBE-1102)", async () => {
    for (const [name, raw] of BAD_MEMORY_CURSORS) {
      for (const path of [
        `${BASE}?cursor=${raw}`,
        `${BASE}/mine?cursor=${raw}`,
        `/v1/memory/semantic/items?scope=team&cursor=${raw}`,
      ]) {
        const res = await as.admin.get(path);
        expect(res.status, `${name} ${path}: ${res.text}`).toBe(400);
        expect((res.json as { code: string }).code, name).toBe("invalid_request");
      }
    }
  });
});
