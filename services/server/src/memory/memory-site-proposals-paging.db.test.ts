import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-667: the Site proposal lists page past 100 (opaque `cursor`, `next_cursor`), `state=closed`
 * lists every decided, withdrawn or expired proposal newest first, and the Site merge-target
 * picker's search (`q` on the Site scope of `/v1/memory/semantic/items`) finds a Site memory
 * beyond the newest 100.
 */
let h: Harness;
const team = randomUUID();
const otherTeam = randomUUID();
const ids = { admin: "", member: "", outsider: "", siteAdmin: "", siteSteward: "" };
type Who = keyof typeof ids;
const as = {} as Record<Who, TestBrowser>;
const WS = "/v1/memory/site-proposals";
const SITE = "/v1/site/memory/proposals";
type Page = {
  proposals: { id: string; state: string; created_at: string }[];
  counts: Record<string, number>;
  next_cursor: string | null;
};

beforeAll(async () => {
  h = await openHarness();
  for (const who of Object.keys(ids) as Who[])
    ids[who] = await h.createUser(`${who}@smpg.test`, who === "siteAdmin" ? "admin" : undefined);
  await h.admin.query(
    `INSERT INTO teams (id, slug, name) VALUES ($1, 'smpg-a', 'Paging A'), ($2, 'smpg-b', 'B')`,
    [team, otherTeam],
  );
  await h.admin.query(
    `INSERT INTO team_members (team_id, user_id, role) VALUES
       ($1, $2, 'team_admin'), ($1, $3, 'member'), ($4, $5, 'team_admin')`,
    [team, ids.admin, ids.member, otherTeam, ids.outsider],
  );
  await h.admin.query(
    `INSERT INTO site_grants (user_id, "grant", granted_by) VALUES ($1, 'memory_steward', $2)`,
    [ids.siteSteward, ids.siteAdmin],
  );
  for (const who of Object.keys(ids) as Who[]) {
    as[who] = await h.signIn(`${who}@smpg.test`);
    if (who === "siteAdmin" || who === "siteSteward") continue;
    const active = who === "outsider" ? otherTeam : team;
    await as[who].put("/v1/me/teams/active", { teamId: active });
    as[who].team = active;
  }
  // 130 waiting for the Site, 120 waiting for a Team admin, 110 closed (rejected or withdrawn),
  // 5 open past expiry (closed too), and 3 from another Workspace. Same second for many rows so the
  // keyset needs the id as tie-breaker.
  const insert = (select: string, params: unknown[]) =>
    h.admin.query(
      `INSERT INTO site_memory_proposals (from_team_id, statement, kind, justification, state,
         proposer_id, team_confirmed_by, team_confirmed_at, decided_by, decided_at, reason,
         created_at, expires_at) ${select}`,
      params,
    );
  const ago = `now() - (g / 3) * interval '1 second'`;
  await insert(
    `SELECT $1::uuid, 'Site waits ' || g, 'fact', 'why', 'awaiting_site', $2::uuid, $3::uuid,
            now(), NULL, NULL, NULL, ${ago}, now() + interval '30 days'
       FROM generate_series(1, 130) g`,
    [team, ids.member, ids.admin],
  );
  await insert(
    `SELECT $1::uuid, 'Team waits ' || g, 'fact', 'why', 'awaiting_team', $2::uuid, NULL, NULL,
            NULL, NULL, NULL, ${ago}, now() + interval '30 days'
       FROM generate_series(1, 120) g`,
    [team, ids.member],
  );
  await insert(
    `SELECT $1::uuid, 'Closed ' || g, 'fact', 'why',
            CASE WHEN g % 2 = 0 THEN 'rejected' ELSE 'withdrawn' END, $2::uuid, $3::uuid, now(),
            CASE WHEN g % 2 = 0 THEN $3::uuid END, CASE WHEN g % 2 = 0 THEN now() END,
            CASE WHEN g % 2 = 0 THEN 'no' END, ${ago}, now() + interval '30 days'
       FROM generate_series(1, 110) g`,
    [team, ids.member, ids.admin],
  );
  await insert(
    `SELECT $1::uuid, 'Lapsed ' || g, 'fact', 'why', 'awaiting_team', $2::uuid, NULL, NULL,
            NULL, NULL, NULL, now() - interval '40 days', now() - interval '10 days'
       FROM generate_series(1, 5) g`,
    [team, ids.member],
  );
  await insert(
    `SELECT $1::uuid, 'Elsewhere ' || g, 'fact', 'why', 'awaiting_team', $2::uuid, NULL, NULL,
            NULL, NULL, NULL, now(), now() + interval '30 days'
       FROM generate_series(1, 3) g`,
    [otherTeam, ids.outsider],
  );
});

afterAll(async () => {
  await h?.close();
});

/** Every page of `path` (which already has a query string), following `next_cursor`. */
async function allPages(who: TestBrowser, path: string): Promise<Page["proposals"]> {
  const out: Page["proposals"] = [];
  let cursor: string | null = null;
  for (let i = 0; i < 10; i++) {
    const r = await who.get(`${path}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const page = r.json as Page;
    expect(page.proposals.length).toBeLessThanOrEqual(100);
    out.push(...page.proposals);
    cursor = page.next_cursor;
    if (cursor === null) return out;
  }
  throw new Error("more pages than expected");
}

const distinct = (ps: Page["proposals"]) => new Set(ps.map((p) => p.id)).size;

describe("paging the Workspace side", () => {
  it("pages each queue past 100 without gaps or repeats, oldest first", async () => {
    const first = (await as.admin.get(`${WS}?state=awaiting_team&limit=100`)).json as Page;
    expect(first.proposals).toHaveLength(100);
    expect(first.next_cursor).toEqual(expect.any(String));
    expect(first.counts.awaiting_team).toBe(120);
    const team = await allPages(as.admin, `${WS}?state=awaiting_team&limit=100`);
    expect(team).toHaveLength(120);
    expect(distinct(team)).toBe(120);
    const times = team.map((p) => Date.parse(p.created_at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const site = await allPages(as.admin, `${WS}?state=awaiting_site&limit=40`);
    expect(site).toHaveLength(130);
    expect(distinct(site)).toBe(130);
  });

  it("lists closed proposals (decided, withdrawn, expired) newest first", async () => {
    const closed = await allPages(as.admin, `${WS}?state=closed&limit=100`);
    expect(closed).toHaveLength(115);
    expect(distinct(closed)).toBe(115);
    expect(closed.every((p) => !["awaiting_team", "awaiting_site"].includes(p.state))).toBe(true);
    const times = closed.map((p) => Date.parse(p.created_at));
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });

  it("keeps a member to their own and another Workspace to its own", async () => {
    const mine = await allPages(as.member, `${WS}?limit=100`);
    expect(mine).toHaveLength(365);
    const other = await allPages(as.outsider, `${WS}?limit=100`);
    expect(other).toHaveLength(3);
  });

  it("refuses a cursor it did not hand out and an oversized page", async () => {
    expect((await as.admin.get(`${WS}?cursor=bogus`)).status).toBe(400);
    expect((await as.admin.get(`${WS}?cursor=${"x".repeat(600)}`)).status).toBe(400);
    expect((await as.admin.get(`${WS}?limit=101`)).status).toBe(400);
  });
});

describe("mine=true: only the caller's own, paged (KOBE-960)", () => {
  const mineTeam = randomUUID();
  const mineIds = { curator: "", colleague: "" };
  const mineAs = {} as Record<keyof typeof mineIds, TestBrowser>;

  beforeAll(async () => {
    for (const who of Object.keys(mineIds) as (keyof typeof mineIds)[])
      mineIds[who] = await h.createUser(`${who}@smpg-mine.test`);
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, 'smpg-mine', 'Mine')`, [
      mineTeam,
    ]);
    await h.admin.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'team_admin'), ($1, $3, 'member')`,
      [mineTeam, mineIds.curator, mineIds.colleague],
    );
    for (const who of Object.keys(mineIds) as (keyof typeof mineIds)[]) {
      mineAs[who] = await h.signIn(`${who}@smpg-mine.test`);
      await mineAs[who].put("/v1/me/teams/active", { teamId: mineTeam });
      mineAs[who].team = mineTeam;
    }
    // The curator proposed 120 still waiting and 4 rejected; the colleague 150 waiting, so a
    // curator's own would need several pages of the Workspace's list.
    await h.admin.query(
      `INSERT INTO site_memory_proposals (from_team_id, statement, kind, justification, state,
         proposer_id, created_at, expires_at)
       SELECT $1::uuid, 'Colleague ' || g, 'fact', 'why', 'awaiting_team', $3::uuid,
              now() - interval '1 hour', now() + interval '30 days'
         FROM generate_series(1, 150) g
       UNION ALL
       SELECT $1::uuid, 'Curator ' || g, 'fact', 'why', 'awaiting_team', $2::uuid,
              now() - (g / 3) * interval '1 second', now() + interval '30 days'
         FROM generate_series(1, 120) g`,
      [mineTeam, mineIds.curator, mineIds.colleague],
    );
    await h.admin.query(
      `INSERT INTO site_memory_proposals (from_team_id, statement, kind, justification, state,
         proposer_id, team_confirmed_by, team_confirmed_at, decided_by, decided_at, reason,
         expires_at)
       SELECT $1::uuid, 'Curator closed ' || g, 'fact', 'why', 'rejected', $2::uuid, $2::uuid,
              now(), $2::uuid, now(), 'no', now() + interval '30 days'
         FROM generate_series(1, 4) g`,
      [mineTeam, mineIds.curator],
    );
  });

  it("gives a curator only their own, across pages, with their own counts", async () => {
    const first = (await mineAs.curator.get(`${WS}?state=awaiting_team&limit=50&mine=true`))
      .json as Page & { proposals: { proposer: { id: string } }[] };
    expect(first.proposals).toHaveLength(50);
    expect(first.counts.awaiting_team).toBe(120);
    expect(first.counts.rejected).toBe(4);
    const own = (await allPages(
      mineAs.curator,
      `${WS}?state=awaiting_team&limit=50&mine=true`,
    )) as (Page["proposals"][number] & { proposer: { id: string } })[];
    expect(own).toHaveLength(120);
    expect(distinct(own)).toBe(120);
    expect(own.every((p) => p.proposer.id === mineIds.curator)).toBe(true);
    const closed = await allPages(mineAs.curator, `${WS}?state=closed&mine=true`);
    expect(closed).toHaveLength(4);
  });

  it("leaves the curator's full list unchanged without mine (or with mine=false)", async () => {
    const all = await allPages(mineAs.curator, `${WS}?state=awaiting_team&limit=100`);
    expect(all).toHaveLength(270);
    const off = await allPages(mineAs.curator, `${WS}?state=awaiting_team&limit=100&mine=false`);
    expect(off).toHaveLength(270);
  });

  it("keeps a member to their own either way", async () => {
    const own = await allPages(mineAs.colleague, `${WS}?state=awaiting_team&limit=100&mine=true`);
    expect(own).toHaveLength(150);
    const plain = await allPages(mineAs.colleague, `${WS}?state=awaiting_team&limit=100`);
    expect(plain).toHaveLength(150);
  });

  it("filters by the signed-in member only: no proposer id from the client", async () => {
    const r = await mineAs.colleague.get(
      `${WS}?mine=true&proposer_id=${mineIds.curator}&state=awaiting_team`,
    );
    expect(r.status).toBe(400);
    expect((await mineAs.curator.get(`${WS}?mine=yes`)).status).toBe(400);
    // The Site queue has no mine filter.
    expect((await as.siteSteward.get(`${SITE}?mine=true`)).status).toBe(400);
  });
});

describe("paging the Site side", () => {
  it("pages the Site queue and the closed list past 100", async () => {
    const queue = await allPages(
      as.siteSteward,
      `${SITE}?state=awaiting_site&from_team_id=${team}`,
    );
    expect(queue).toHaveLength(130);
    expect(distinct(queue)).toBe(130);
    // The Site sees only what a Team admin confirmed: the 55 rejected and 55 confirmed-then-withdrawn.
    const closed = await allPages(as.siteSteward, `${SITE}?state=closed&from_team_id=${team}`);
    expect(closed).toHaveLength(110);
    expect((await as.siteSteward.get(`${SITE}?cursor=bogus`)).status).toBe(400);
  });
});

describe("searching Site memories (the merge-target picker)", () => {
  it("finds a Site memory beyond the newest 100 by its words; caps the query", async () => {
    const statements = Array.from({ length: 105 }, (_, i) => `Filler convention number ${i}`);
    statements[0] = "Quarterly invoices are approved by the controller";
    // Oldest first, so the one searched for is past the newest 100.
    for (const statement of statements) {
      const r = await as.siteAdmin.post("/v1/memory/semantic/items", {
        scope: "site",
        kind: "convention",
        statement,
        overrides: { lint: true },
      });
      expect(r.status, JSON.stringify(r.json)).toBe(201);
    }
    type Items = { items: { statement: string }[] };
    const newest = (await as.siteAdmin.get("/v1/memory/semantic/items?scope=site&limit=100"))
      .json as Items;
    expect(newest.items.map((i) => i.statement)).not.toContain(statements[0]);
    const found = await as.siteSteward.get(
      `/v1/memory/semantic/items?scope=site&status=active&limit=100&q=${encodeURIComponent("controller invoices")}`,
    );
    expect(found.status, JSON.stringify(found.json)).toBe(200);
    expect((found.json as Items).items.map((i) => i.statement)).toEqual([statements[0]]);
    expect(
      (await as.siteSteward.get(`/v1/memory/semantic/items?scope=site&q=${"a".repeat(201)}`))
        .status,
    ).toBe(400);
  });
});
