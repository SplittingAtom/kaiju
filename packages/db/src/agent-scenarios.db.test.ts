import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createDb, type KaijuDatabase } from "./client.js";
import {
  AGENT_SCENARIOS_MAX,
  agentScenarioResults,
  agentScenarioRuns,
  siteAgentScenarios,
  siteAgents,
  teamAgentScenarios,
  teamAgents,
  teams,
  threads,
  users,
} from "./schema/index.js";
import { withTeam } from "./with-team.js";
import { pgCodeOf } from "./pg-errors.js";

/**
 * Agent builder scenarios (KOBE-1032, spec agent-builder 5.7, 6.1 rows 4-6): the 25-per-agent cap
 * on both scenario tables, team isolation of the team tables, the scenario thread rules and the
 * cascade with the agent. Runs as the app role.
 */
const teamA = randomUUID();
const teamB = randomUUID();
const alice = randomUUID();
let app: KaijuDatabase;

beforeAll(async () => {
  const owner = createDb(inject("ownerUrl"));
  await owner.db.insert(teams).values([
    { id: teamA, slug: `sc-a-${teamA.slice(0, 8)}`, name: "Scenarios A" },
    { id: teamB, slug: `sc-b-${teamB.slice(0, 8)}`, name: "Scenarios B" },
  ]);
  await owner.db.insert(users).values({ id: alice, name: "Alice", email: `${alice}@sc.test` });
  await owner.close();
  app = createDb(inject("appUrl"));
});

afterAll(() => app.close());

async function sqlState(promise: Promise<unknown>): Promise<string | undefined> {
  const err: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  if (err === undefined) return undefined;
  return pgCodeOf(err) ?? String(err);
}

async function teamAgent(teamId: string): Promise<string> {
  return withTeam(app.db, teamId, async (tx) => {
    const [row] = await tx
      .insert(teamAgents)
      .values({
        teamId,
        ownerUserId: alice,
        slug: `a-${randomUUID().slice(0, 8)}`,
        frontmatter: { name: "A" },
      })
      .returning({ id: teamAgents.id });
    if (!row) throw new Error("no agent");
    return row.id;
  });
}

const scenario = (n: number) => ({
  title: `Scenario ${n}`,
  prompt: `Prompt ${n}`,
  position: n % AGENT_SCENARIOS_MAX,
  createdBy: alice,
  updatedBy: alice,
});

describe("team_agent_scenarios", () => {
  it("refuses the 26th scenario of an agent", async () => {
    const agentId = await teamAgent(teamA);
    await withTeam(app.db, teamA, (tx) =>
      tx.insert(teamAgentScenarios).values(
        Array.from({ length: AGENT_SCENARIOS_MAX }, (_, i) => ({
          teamId: teamA,
          agentId,
          ...scenario(i),
        })),
      ),
    );
    const refused = await sqlState(
      withTeam(app.db, teamA, (tx) =>
        tx.insert(teamAgentScenarios).values({ teamId: teamA, agentId, ...scenario(25) }),
      ),
    );
    expect(refused).toBe("23514");
    // Another agent has its own 25.
    const other = await teamAgent(teamA);
    await withTeam(app.db, teamA, (tx) =>
      tx.insert(teamAgentScenarios).values({ teamId: teamA, agentId: other, ...scenario(0) }),
    );
  });

  it("is invisible to another team and refuses writes into it", async () => {
    const agentId = await teamAgent(teamA);
    await withTeam(app.db, teamA, (tx) =>
      tx.insert(teamAgentScenarios).values({ teamId: teamA, agentId, ...scenario(1) }),
    );
    const seen = await withTeam(app.db, teamB, (tx) =>
      tx.execute(sql`SELECT 1 FROM team_agent_scenarios WHERE agent_id = ${agentId}`),
    );
    expect(seen.rows).toHaveLength(0);
    const refused = await sqlState(
      withTeam(app.db, teamB, (tx) =>
        tx.insert(teamAgentScenarios).values({ teamId: teamA, agentId, ...scenario(2) }),
      ),
    );
    expect(refused).toBe("42501");
  });

  it("checks the sizes and goes with its agent", async () => {
    const agentId = await teamAgent(teamA);
    const tooLong = await sqlState(
      withTeam(app.db, teamA, (tx) =>
        tx
          .insert(teamAgentScenarios)
          .values({ teamId: teamA, agentId, ...scenario(0), prompt: "x".repeat(8_001) }),
      ),
    );
    expect(tooLong).toBe("23514");
    await withTeam(app.db, teamA, (tx) =>
      tx.insert(teamAgentScenarios).values({ teamId: teamA, agentId, ...scenario(0) }),
    );
    await withTeam(app.db, teamA, (tx) =>
      tx.execute(sql`DELETE FROM team_agents WHERE team_id = ${teamA} AND id = ${agentId}`),
    );
    const left = await withTeam(app.db, teamA, (tx) =>
      tx.execute(sql`SELECT 1 FROM team_agent_scenarios WHERE agent_id = ${agentId}`),
    );
    expect(left.rows).toHaveLength(0);
  });
});

describe("site_agent_scenarios", () => {
  it("caps a personal agent's scenarios at 25 and cascades with it", async () => {
    const [agent] = await app.db
      .insert(siteAgents)
      .values({
        scope: "personal",
        ownerUserId: alice,
        slug: `p-${randomUUID().slice(0, 8)}`,
        frontmatter: { name: "P" },
      })
      .returning({ id: siteAgents.id });
    const agentId = agent?.id ?? "";
    await app.db
      .insert(siteAgentScenarios)
      .values(Array.from({ length: AGENT_SCENARIOS_MAX }, (_, i) => ({ agentId, ...scenario(i) })));
    expect(
      await sqlState(app.db.insert(siteAgentScenarios).values({ agentId, ...scenario(3) })),
    ).toBe("23514");
    await app.db.execute(sql`DELETE FROM site_agents WHERE id = ${agentId}`);
    const left = await app.db.execute(
      sql`SELECT 1 FROM site_agent_scenarios WHERE agent_id = ${agentId}`,
    );
    expect(left.rows).toHaveLength(0);
  });
});

describe("agent_scenario_runs and results", () => {
  async function run(teamId: string) {
    return withTeam(app.db, teamId, async (tx) => {
      const [row] = await tx
        .insert(agentScenarioRuns)
        .values({
          teamId,
          agentScope: "team",
          agentId: randomUUID(),
          requestedBy: alice,
          draftRevision: 3,
          scenarios: [{ id: randomUUID(), title: "T", prompt: "P", expected: null }],
          estimate: { executions: 1 },
          models: { draft: "m" },
          progressTotal: 1,
        })
        .returning({ id: agentScenarioRuns.id });
      return row?.id ?? "";
    });
  }

  it("needs a side, and keeps runs in their team", async () => {
    const noSide = await sqlState(
      withTeam(app.db, teamA, (tx) =>
        tx.insert(agentScenarioRuns).values({
          teamId: teamA,
          agentScope: "team",
          agentId: randomUUID(),
          requestedBy: alice,
          scenarios: [{ id: randomUUID(), title: "T", prompt: "P", expected: null }],
          estimate: {},
          models: {},
          progressTotal: 1,
        }),
      ),
    );
    expect(noSide).toBe("23514");
    const id = await run(teamA);
    const seen = await withTeam(app.db, teamB, (tx) =>
      tx.execute(sql`SELECT 1 FROM agent_scenario_runs WHERE id = ${id}`),
    );
    expect(seen.rows).toHaveLength(0);
  });

  it("ties a result's thread to an execution thread of its own run", async () => {
    const runId = await run(teamA);
    const otherRun = await run(teamA);
    const scenarioId = randomUUID();
    await withTeam(app.db, teamA, async (tx) => {
      await tx
        .insert(agentScenarioResults)
        .values({ teamId: teamA, scenarioRunId: runId, scenarioId, side: "draft" });
    });
    const mkThread = (extra: Partial<typeof threads.$inferInsert>) =>
      withTeam(app.db, teamA, async (tx) => {
        const [t] = await tx
          .insert(threads)
          .values({ teamId: teamA, ownerUserId: alice, title: null, ...extra })
          .returning({ id: threads.id });
        return t?.id ?? "";
      });
    // A scenario run's thread must be an eval thread of no skill eval.
    expect(await sqlState(mkThread({ agentScenarioRunId: runId }))).toBe("23514");
    const good = await mkThread({ skillEval: true, agentScenarioRunId: runId });
    const wrong = await mkThread({ skillEval: true, agentScenarioRunId: otherRun });
    const plain = await mkThread({});
    const setThread = (threadId: string) =>
      sqlState(
        withTeam(app.db, teamA, (tx) =>
          tx.execute(sql`
            UPDATE agent_scenario_results SET thread_id = ${threadId}, state = 'starting',
                   deadline_at = now() + interval '1 minute'
             WHERE team_id = ${teamA} AND scenario_run_id = ${runId}`),
        ),
      );
    expect(await setThread(plain)).toBe("23514");
    expect(await setThread(wrong)).toBe("23514");
    expect(await setThread(good)).toBeUndefined();
    // The thread keeps its scenario run.
    expect(
      await sqlState(
        withTeam(app.db, teamA, (tx) =>
          tx.execute(
            sql`UPDATE threads SET agent_scenario_run_id = ${otherRun} WHERE team_id = ${teamA} AND id = ${good}`,
          ),
        ),
      ),
    ).toBe("55000");
  });

  it("lets a draft-side execution thread be a builder test thread, nothing else", async () => {
    const runId = await run(teamA);
    const agentId = await teamAgent(teamA);
    const insert = (extra: Partial<typeof threads.$inferInsert>) =>
      sqlState(
        withTeam(app.db, teamA, (tx) =>
          tx.insert(threads).values({
            teamId: teamA,
            ownerUserId: alice,
            title: null,
            skillEval: true,
            isTest: true,
            agentScope: "team",
            agentId,
            ...extra,
          }),
        ),
      );
    expect(await insert({ agentScenarioRunId: runId })).toBeUndefined();
    // Any other eval thread still can't be a builder test thread.
    expect(await insert({})).toBe("23514");
    // Purging the run clears the thread's link and keeps the thread (retention).
    await withTeam(app.db, teamA, (tx) =>
      tx.execute(sql`DELETE FROM agent_scenario_runs WHERE team_id = ${teamA} AND id = ${runId}`),
    );
    const kept = await withTeam(app.db, teamA, (tx) =>
      tx.execute<{ n: string }>(sql`
        SELECT count(*) AS n FROM threads
         WHERE team_id = ${teamA} AND agent_id = ${agentId} AND skill_eval AND is_test
           AND agent_scenario_run_id IS NULL`),
    );
    expect(Number(kept.rows[0]?.n)).toBe(1);
  });
});
