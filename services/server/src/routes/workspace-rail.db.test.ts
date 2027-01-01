import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { TestBrowser } from "../testing/browser.js";
import { openHarness, type Harness } from "../testing/harness.js";

/**
 * KOBE-1129 (Workspace Rail, WR-3): `GET/PUT /v1/team/workspace-rail` against Postgres. Each
 * member's layout is their own, per Workspace: another member of the same Workspace never sees
 * or changes it (the cross-member probe), and the same member's layout in another Workspace is
 * separate. Bounds, the body cap and non-members are refused.
 */
const teamA = randomUUID();
const teamB = randomUUID();
const outside = randomUUID();
let h: Harness;
let alice: TestBrowser;
let aliceInB: TestBrowser;
let bob: TestBrowser;
let carol: TestBrowser;

const PATH = "/v1/team/workspace-rail";
const LAYOUT = {
  open: ["projects", "memory", "app:lake.picker"],
  sizes: { projects: 2, memory: 1 },
};

async function member(teamId: string, userId: string, role = "member") {
  await h.admin.query(`INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, $3)`, [
    teamId,
    userId,
    role,
  ]);
}

async function signInTo(email: string, teamId: string): Promise<TestBrowser> {
  const b = await h.signIn(email);
  expect((await b.put("/v1/me/teams/active", { teamId })).status).toBe(200);
  b.team = teamId;
  return b;
}

beforeAll(async () => {
  h = await openHarness();
  for (const [id, slug] of [
    [teamA, "wr-a"],
    [teamB, "wr-b"],
    [outside, "wr-out"],
  ] as const) {
    await h.admin.query(`INSERT INTO teams (id, slug, name) VALUES ($1, $2, 'T')`, [id, slug]);
  }
  const aliceId = await h.createUser("alice@wr.test");
  const bobId = await h.createUser("bob@wr.test");
  const carolId = await h.createUser("carol@wr.test");
  await member(teamA, aliceId);
  await member(teamB, aliceId);
  await member(teamA, bobId, "team_admin");
  await member(outside, carolId);
  alice = await signInTo("alice@wr.test", teamA);
  aliceInB = await signInTo("alice@wr.test", teamB);
  bob = await signInTo("bob@wr.test", teamA);
  carol = await signInTo("carol@wr.test", outside);
});

afterAll(async () => {
  await h.close();
});

describe("/v1/team/workspace-rail", () => {
  it("answers null until the member saves, then their layout", async () => {
    expect((await alice.get(PATH)).json).toEqual({ layout: null });
    const saved = await alice.put(PATH, LAYOUT);
    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({ layout: LAYOUT });
    expect((await alice.get(PATH)).json).toEqual({ layout: LAYOUT });
  });

  it("keeps each member's layout their own (cross-member probe)", async () => {
    // Bob, a Workspace admin of the same Workspace, sees only his own (none yet).
    expect((await bob.get(PATH)).json).toEqual({ layout: null });
    const bobs = { open: ["shared-folders", "my-files"], sizes: { "shared-folders": 2 } };
    await bob.put(PATH, bobs);
    expect((await bob.get(PATH)).json).toEqual({ layout: bobs });
    // Alice's is untouched by Bob's save.
    expect((await alice.get(PATH)).json).toEqual({ layout: LAYOUT });
    // A member id in the body is refused: there is nothing to name.
    expect((await bob.put(PATH, { ...bobs, user_id: randomUUID() })).status).toBe(400);
    const rows = await h.admin.query<{ user_id: string }>(
      `SELECT user_id FROM workspace_rail_layouts WHERE team_id = $1`,
      [teamA],
    );
    expect(rows.rows).toHaveLength(2);
  });

  it("keeps the same member's layout per Workspace", async () => {
    expect((await aliceInB.get(PATH)).json).toEqual({ layout: null });
    await aliceInB.put(PATH, { open: [], sizes: {} });
    expect((await aliceInB.get(PATH)).json).toEqual({ layout: { open: [], sizes: {} } });
    expect((await alice.get(PATH)).json).toEqual({ layout: LAYOUT });
  });

  it("refuses unknown sections, duplicates, bounds and extra keys", async () => {
    for (const body of [
      { open: ["threads"], sizes: {} },
      { open: ["projects", "projects"], sizes: {} },
      { open: ["projects"], sizes: { projects: 0 } },
      { open: ["projects"], sizes: { projects: 1000 } },
      { open: ["app:"], sizes: {} },
      { open: ["projects"] },
      { open: ["projects"], sizes: {}, extra: true },
    ]) {
      expect((await alice.put(PATH, body)).status, JSON.stringify(body)).toBe(400);
    }
    const huge = { open: ["projects"], sizes: {}, pad: "x".repeat(5000) };
    expect((await alice.put(PATH, huge)).status).toBe(413);
    expect((await alice.get(PATH)).json).toEqual({ layout: LAYOUT });
  });

  it("refuses a Workspace the caller is not a member of", async () => {
    // Naming another Workspace is refused before the route (not the active one: 409).
    carol.team = teamA;
    expect((await carol.get(PATH)).status).toBe(409);
    expect((await carol.put(PATH, LAYOUT)).status).toBe(409);
    carol.team = outside;
    const rows = await h.admin.query(
      `SELECT 1 FROM workspace_rail_layouts WHERE team_id = $1 AND user_id NOT IN
         (SELECT user_id FROM team_members WHERE team_id = $1)`,
      [teamA],
    );
    expect(rows.rows).toHaveLength(0);
  });
});
