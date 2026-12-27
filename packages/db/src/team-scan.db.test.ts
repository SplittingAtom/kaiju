import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb } from "./client.js";
import { listMemberships } from "./memberships.js";
import { teamMembers, teams, users, type TeamState } from "./schema/index.js";
import { listTeamChoices } from "./team-choices.js";
import { scanTeams } from "./team-scan.js";
import { LIVE_TEAM_STATES, VISIBLE_TEAM_STATES, WORKING_TEAM_STATES } from "./team-states.js";
import { withTeam } from "./with-team.js";
import { withUser } from "./with-user.js";

/** KOBE-789: scanTeams visits only the Workspace states its caller names. */
const app = createDb(inject("appUrl"), { max: 1 });
afterAll(() => app.close());

const user = randomUUID();
const byState = {
  active: randomUUID(),
  pending_deletion: randomUUID(),
  deleting: randomUUID(),
  deleted: randomUUID(),
} satisfies Record<TeamState, string>;

beforeAll(async () => {
  await app.db.insert(users).values({ id: user, name: "U", email: `${user}@scan.test` });
  for (const [state, id] of Object.entries(byState)) {
    await app.db.insert(teams).values({ id, slug: `s-${id.slice(0, 8)}`, name: `Scan ${state}` });
    await withTeam(app.db, id, (tx) =>
      tx.insert(teamMembers).values({ teamId: id, userId: user, role: "contributor" }),
    );
  }
  // The guard's steps (request, approval, grace) are DW-1's tests; here only the state matters.
  const admin = new pg.Client({ connectionString: inject("adminUrl") });
  await admin.connect();
  try {
    await admin.query(`SET session_replication_role = replica`);
    for (const [state, id] of Object.entries(byState)) {
      await admin.query(`UPDATE teams SET state = $2 WHERE id = $1`, [id, state]);
    }
  } finally {
    await admin.end();
  }
});

const mine = (ids: readonly string[]) =>
  ids.filter((id) => (Object.values(byState) as string[]).includes(id)).sort();

describe("scanTeams states (KOBE-789)", () => {
  it.each([
    ["working", WORKING_TEAM_STATES, ["active"]],
    ["visible", VISIBLE_TEAM_STATES, ["active", "pending_deletion"]],
    ["live", LIVE_TEAM_STATES, ["active", "pending_deletion", "deleting"]],
    ["deleted only", ["deleted"] as const, ["deleted"]],
  ] as const)("%s: visits only those states", async (_name, states, expected) => {
    const seen = await scanTeams(app.db, "test", states, async (_tx, team) => ({
      id: team.id,
      state: team.state,
    }));
    const ours = seen.filter((t) => mine([t.id]).length > 0);
    expect(ours.map((t) => t.state).sort()).toEqual([...expected].sort());
    expect(mine(ours.map((t) => t.id))).toEqual(mine(expected.map((s) => byState[s as TeamState])));
  });

  it("refuses an empty state list (every caller decides)", async () => {
    await expect(scanTeams(app.db, "test", [], () => Promise.resolve(1))).rejects.toThrow(
      /at least one state/,
    );
  });

  it("refuses inside a team transaction", async () => {
    await expect(
      withTeam(app.db, byState.active, (tx) =>
        scanTeams(tx as never, "test", LIVE_TEAM_STATES, () => Promise.resolve(1)),
      ),
    ).rejects.toThrow(/test: cannot run inside a team transaction/);
  });

  it("refuses inside a withUser() scope (KOBE-1098)", async () => {
    let visited = 0;
    await expect(
      withUser(app.db, user, (tx) =>
        scanTeams(tx as never, "test", LIVE_TEAM_STATES, () => Promise.resolve(++visited)),
      ),
    ).rejects.toThrow(/test: cannot run inside a user transaction/);
    expect(visited).toBe(0);
  });

  it("the switcher lists active and pending Workspaces, with their state", async () => {
    const choices = await listTeamChoices(app.db, user);
    expect(choices.map((c) => c.state).sort()).toEqual(["active", "pending_deletion"]);
    const memberships = await listMemberships(app.db, user);
    expect(mine(memberships.map((m) => m.teamId))).toEqual(
      mine([byState.active, byState.pending_deletion]),
    );
  });
});
