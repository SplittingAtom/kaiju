import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTeam } from "@kaiju/db";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";
import {
  approvalTrend,
  localDay,
  runTrends,
  trendWindow,
  usageTrends,
  type Trend,
  type TrendRange,
} from "./trends.js";

/**
 * KOBE-978: the console homes' sparkline series. Calendar days in the viewer's time zone, empty
 * days as 0, the previous period's total, only the team's own rows, the Site's sum over
 * Workspaces, and the `days`/`tz` parameters.
 */
const TEAM_URL = "/v1/team/summary";
const SITE_URL = "/v1/site/summary";
const AKL = "Pacific/Auckland";

let h: Harness;
let owner: TestBrowser;
let alice: TestBrowser;
const ids = { owner: "", alice: "", carol: "" };
let north = "";
let south = "";

interface Tile {
  kind: string;
  data?: { trend?: Trend } & Record<string, unknown>;
  error?: true;
}

/** The instant of local time `hh:mm` on the day `offset` days from today in `tz`. */
async function localAt(tz: string, offset: number, hhmm: string): Promise<Date> {
  const today = localDay(new Date(), tz);
  const r = await h.admin.query<{ at: Date }>(
    `SELECT (($1::date + $2::int) + $3::time) AT TIME ZONE $4 AS at`,
    [today, offset, hhmm, tz],
  );
  return r.rows[0]?.at as Date;
}

async function thread(team: string, user: string): Promise<string> {
  const t = await h.admin.query<{ id: string }>(
    `INSERT INTO threads (team_id, owner_user_id, title) VALUES ($1, $2, 't') RETURNING id`,
    [team, user],
  );
  return t.rows[0]?.id as string;
}

async function run(team: string, threadId: string, status: string, at: Date): Promise<string> {
  const id = randomUUID();
  await h.admin.query(
    `INSERT INTO runs (team_id, id, thread_id, trigger, status, started_at, ended_at, created_at)
     VALUES ($1, $2, $3, 'user', $4, $5, $5, $5)`,
    [team, id, threadId, status, at],
  );
  return id;
}

async function usage(team: string, user: string, at: Date, status: number, cost: number) {
  await h.admin.query(
    `INSERT INTO run_usage (team_id, user_id, sandbox_id, at, route, model, status, input_tokens,
                            output_tokens, usage_source, cost_usd, duration_ms)
     VALUES ($1, $2, gen_random_uuid(), $3, 'openai', 'openai/gpt', $4, 10, 10, 'reported', $5, 1)`,
    [team, user, at, status, cost],
  );
}

async function approval(team: string, runId: string, threadId: string, user: string, at: Date) {
  await h.admin.query(
    `INSERT INTO approvals (team_id, run_id, thread_id, connection_id, user_id, tool_call_id, tool,
                            input_canonical, risk, reasons, status, expires_at, created_at)
     VALUES ($1, $2, $3, gen_random_uuid(), $4, $5, 'bash', '{}', 'write', '[]', 'pending',
             $6, $6)`,
    [team, runId, threadId, user, randomUUID(), at],
  );
}

const values = (t: Trend | undefined) => t?.points.map((p) => p.value);
const zerosWith = (n: number, at: Readonly<Record<number, number>>) =>
  Array.from({ length: n }, (_, i) => at[n - 1 - i] ?? 0);

async function tiles(who: TestBrowser, url: string): Promise<Tile[]> {
  const res = await who.get(url);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as { tiles: Tile[] }).tiles;
}
const trendOf = (ts: Tile[], kind: string) => {
  const t = ts.find((x) => x.kind === kind);
  expect(t?.error, kind).toBeUndefined();
  return t?.data?.trend;
};

beforeAll(async () => {
  h = await openHarness();
  ids.owner = await h.createUser("owner@trend.test", "owner");
  ids.alice = await h.createUser("alice@trend.test");
  ids.carol = await h.createUser("carol@trend.test");
  owner = await h.signIn("owner@trend.test");
  alice = await h.signIn("alice@trend.test");
  const create = async (slug: string, adminUserId: string) => {
    const res = await owner.post("/v1/site/teams", { slug, name: slug, adminUserId });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json.team.id as string;
  };
  north = await create("north", ids.alice);
  south = await create("south", ids.carol);
  const act = await alice.put("/v1/me/teams/active", { teamId: north });
  expect(act.status).toBe(200);
  alice.team = north;

  // North, in Auckland local time: today 00:30 (a run, $1.5, an approval), two days ago 23:30
  // (a failed run, a 503), eight days ago noon (two runs, a 429: the previous 7-day period),
  // twenty days ago noon (one run: only in the 30-day view's previous period), forty days ago
  // (outside every window).
  const tn = await thread(north, ids.alice);
  const today = await localAt(AKL, 0, "00:30");
  const r1 = await run(north, tn, "completed", today);
  await usage(north, ids.alice, today, 200, 1.5);
  await approval(north, r1, tn, ids.alice, today);
  const twoAgo = await localAt(AKL, -2, "23:30");
  await run(north, tn, "failed", twoAgo);
  await usage(north, ids.alice, twoAgo, 503, 0);
  const eightAgo = await localAt(AKL, -8, "12:00");
  await run(north, tn, "completed", eightAgo);
  await run(north, tn, "completed", eightAgo);
  await usage(north, ids.alice, eightAgo, 429, 0.25);
  await run(north, tn, "completed", await localAt(AKL, -20, "12:00"));
  await run(north, tn, "completed", await localAt(AKL, -40, "12:00"));

  // South: three runs today (Auckland noon) and $2: never in North's figures.
  const ts = await thread(south, ids.carol);
  const southNoon = await localAt(AKL, 0, "12:00");
  for (let i = 0; i < 3; i++) await run(south, ts, "completed", southNoon);
  await usage(south, ids.carol, southNoon, 200, 2);
});

afterAll(async () => {
  await h?.close();
});

describe("Workspace sparkline series", () => {
  it("counts calendar days in the viewer's time zone, empty days 0, previous period totalled", async () => {
    const ts = await tiles(alice, `${TEAM_URL}?days=7&tz=${encodeURIComponent(AKL)}`);
    const runs = trendOf(ts, "runs");
    expect(runs?.points.map((p) => p.day)).toEqual(
      trendWindow(new Date(), 7, AKL).calendar.slice(7),
    );
    expect(values(runs)).toEqual(zerosWith(7, { 0: 1, 2: 1 }));
    expect(runs?.previous).toBe(2);
    expect(values(trendOf(ts, "failures"))).toEqual(zerosWith(7, { 2: 1 }));
    expect(trendOf(ts, "failures")?.previous).toBe(0);
    expect(values(trendOf(ts, "usage"))).toEqual(zerosWith(7, { 0: 1.5 }));
    expect(trendOf(ts, "usage")?.previous).toBe(0.25);
    expect(values(trendOf(ts, "provider_errors"))).toEqual(zerosWith(7, { 2: 1 }));
    expect(trendOf(ts, "provider_errors")?.previous).toBe(1);
    expect(values(trendOf(ts, "approvals"))).toEqual(zerosWith(7, { 0: 1 }));
  });

  it("moves rows across midnight with the time zone (UTC is 13 hours behind Auckland)", async () => {
    const ts = await tiles(alice, `${TEAM_URL}?tz=UTC`);
    const runs = trendOf(ts, "runs");
    // Auckland's today 00:30 is yesterday 11:30 in UTC; two days ago 23:30 is two days ago 10:30.
    const utcToday = localDay(new Date(), "UTC");
    const expected = new Map<string, number>();
    for (const at of [await localAt(AKL, 0, "00:30"), await localAt(AKL, -2, "23:30")]) {
      const day = localDay(at, "UTC");
      expected.set(day, (expected.get(day) ?? 0) + 1);
    }
    expect(runs?.points.at(-1)?.day).toBe(utcToday);
    for (const p of runs?.points ?? []) expect(p.value, p.day).toBe(expected.get(p.day) ?? 0);
  });

  it("answers 30 days with the 30 days before as the previous period", async () => {
    const res = await alice.get(`${TEAM_URL}?days=30&tz=${encodeURIComponent(AKL)}`);
    expect(res.status).toBe(200);
    expect(res.json.range).toEqual({ days: 30, timeZone: AKL });
    const runs = trendOf(res.json.tiles as Tile[], "runs");
    expect(runs?.points).toHaveLength(30);
    expect(values(runs)).toEqual(zerosWith(30, { 0: 1, 2: 1, 8: 2, 20: 1 }));
    expect(runs?.previous).toBe(1); // forty days ago
  });

  it("reads only the team's rows, also when queried for another team under RLS", async () => {
    const db = h.deps.database.db;
    const t = trendWindow(new Date(), 7 as TrendRange, AKL);
    const southSeenFromNorth = await withTeam(db, north, (tx) => runTrends(tx, south, t));
    expect(values(southSeenFromNorth.runs)).toEqual(zerosWith(7, {}));
    const southOwn = await withTeam(db, south, (tx) => usageTrends(tx, south, t));
    expect(values(southOwn.costUsd)).toEqual(zerosWith(7, { 0: 2 }));
    const northApprovals = await withTeam(db, north, (tx) => approvalTrend(tx, north, t));
    expect(northApprovals.previous).toBe(0);
  });

  it("refuses a range or time zone it does not know", async () => {
    for (const q of ["days=14", "days=7d", "tz=Mars%2FOlympus", "tz=UTC%27%3B"]) {
      const res = await alice.get(`${TEAM_URL}?${q}`);
      expect(res.status, q).toBe(400);
      expect(res.json.code).toBe("invalid_request");
    }
    expect((await owner.get(`${SITE_URL}?days=31`)).status).toBe(400);
  });
});

describe("answers computed per user (KOBE-978 review)", () => {
  it("limits cache misses, so many time zones cannot turn the cache off; cached answers still come", async () => {
    const carol = await h.signIn("carol@trend.test");
    expect((await carol.put("/v1/me/teams/active", { teamId: south })).status).toBe(200);
    carol.team = south;
    const zones = ["Europe/Paris", "Europe/Berlin", "Asia/Tokyo", "Asia/Dubai", "America/Chicago"];
    const statuses: number[] = [];
    for (const tz of [...zones, "America/Denver", "America/Phoenix"]) {
      statuses.push((await carol.get(`${TEAM_URL}?tz=${encodeURIComponent(tz)}`)).status);
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429]);
    // Paris is cached: no computation, so it still answers.
    expect((await carol.get(`${TEAM_URL}?tz=Europe%2FParis`)).status).toBe(200);
  });
});

describe("Site sparkline series", () => {
  it("adds the Workspaces' series day by day", async () => {
    const res = await owner.get(`${SITE_URL}?days=7&tz=${encodeURIComponent(AKL)}`);
    expect(res.status).toBe(200);
    expect(res.json.range).toEqual({ days: 7, timeZone: AKL });
    const ts = res.json.tiles as Tile[];
    expect(values(trendOf(ts, "runs"))).toEqual(zerosWith(7, { 0: 4, 2: 1 }));
    expect(trendOf(ts, "runs")?.previous).toBe(2);
    expect(values(trendOf(ts, "usage"))).toEqual(zerosWith(7, { 0: 3.5 }));
    expect(values(trendOf(ts, "failures"))).toEqual(zerosWith(7, { 2: 1 }));
    expect(values(trendOf(ts, "provider_errors"))).toEqual(zerosWith(7, { 2: 1 }));
    expect(values(trendOf(ts, "approvals"))).toEqual(zerosWith(7, { 0: 1 }));
    // Tiles without a number have no series.
    expect(ts.find((t) => t.kind === "workspaces")?.data?.trend).toBeUndefined();
  });
});
