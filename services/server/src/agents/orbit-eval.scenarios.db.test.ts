import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createOrbitAgentTools } from "./eval/agent-tools.js";
import {
  ANY,
  builder,
  builderId,
  clean,
  draft,
  evals,
  finance,
  h,
  kube,
  publish,
  report,
  runner,
  settled,
  siteMinimum,
  useOrbitEvalHarness,
  type JobResult,
} from "./orbit-eval.test-helpers.js";

/**
 * KOBE-1038 (Agent builder 5.7, 5.9, 5.15, AB-20, AB-21, §11 choices 7 and 9): the agent's own
 * scenarios run as an Orbit suite held to the Site minimum, and a run needs the member to confirm
 * its estimate first. Team-owned agents always need Orbit (choice 6), so every publish here runs it.
 */
let jobResult: JobResult;
useOrbitEvalHarness({
  jobResult: () => jobResult,
  gateOpen: () => true,
  reset: () => {
    jobResult = clean();
  },
});

async function scenario(id: string, title: string, expected?: string): Promise<string> {
  const res = await builder.post(`/v1/agents/${id}/scenarios`, {
    title,
    prompt: `Prompt for ${title}`,
    ...(expected === undefined ? {} : { expected }),
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.scenario.id as string;
}

const suite = (results: { id: string; status: "passed" | "failed" | "error" }[]) => ({
  suite: "agent-scenarios",
  cases: results.length,
  scored: results.filter((r) => r.status !== "error").length,
  failed: results.filter((r) => r.status === "failed").length,
  errors: results.filter((r) => r.status === "error").length,
  failure_rate: null,
  results,
});

type Map = { metadata: { name: string }; data: Record<string, string> };
type Job = {
  metadata: { name: string };
  spec: { template: { spec: { containers: { args?: string[] }[] } } };
};

describe("Orbit estimate and confirm (AB-20)", () => {
  it("refuses an unconfirmed run with the estimate, shows it in Publish…, then runs once confirmed", async () => {
    const id = await draft();
    await scenario(id, "Graded", "Says it is done.");
    const plan = await builder.get(`/v1/agents/${id}/publish-plan`);
    expect(plan.status, JSON.stringify(plan.json)).toBe(200);
    expect(plan.json.orbit).toMatchObject({ required: true, status: "needs_run" });
    expect(plan.json.orbit.estimate).toMatchObject({
      samples: 6,
      scenarios: 1,
      cases: 0,
      basis: "suite_size",
    });
    const unconfirmed = await builder.request("POST", `/v1/agents/${id}/publish`, {}, ANY);
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.json).toMatchObject({
      code: "orbit_confirm_required",
      estimate: { samples: 6 },
    });
    expect(await evals(id)).toMatchObject({ evals: [] });
  });

  it("refuses a run that would go over the member's dollar budget", async () => {
    const id = await draft();
    // Prices for the team's model so the estimate has a cost, and a budget below it.
    await h.admin.query(
      `UPDATE model_catalog SET input_usd_per_mtok = 1000, output_usd_per_mtok = 1000
        WHERE alias IN (SELECT alias FROM team_models WHERE team_id = $1)`,
      [finance],
    );
    await h.admin.query(
      `INSERT INTO team_budgets (team_id, user_id, monthly_usd, updated_by) VALUES ($1, $2, 1, $2)`,
      [finance, builderId],
    );
    try {
      const res = await publish(id);
      expect(res.status, JSON.stringify(res.json)).toBe(409);
      expect(res.json.code).toBe("budget_would_exceed");
      expect(await evals(id)).toMatchObject({ evals: [] });
    } finally {
      await h.admin.query(`DELETE FROM team_budgets WHERE team_id = $1 AND user_id = $2`, [
        finance,
        builderId,
      ]);
      await h.admin.query(
        `UPDATE model_catalog SET input_usd_per_mtok = NULL, output_usd_per_mtok = NULL
          WHERE alias IN (SELECT alias FROM team_models WHERE team_id = $1)`,
        [finance],
      );
    }
  });
});

describe("run_agent_orbit (the conversation's card)", () => {
  it("answers the decision and the estimate; nothing runs", async () => {
    const id = await draft();
    await scenario(id, "Graded", "Says it is done.");
    const tools = createOrbitAgentTools(h.deps.database.db, runner);
    const out = await tools.estimate(
      {
        teamId: finance,
        userId: builderId,
        role: "contributor",
        db: h.deps.database.db,
        threadId: randomUUID(),
        runId: randomUUID(),
        toolCallId: "call-1",
      },
      id,
    );
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect(out.ok && out.result).toMatchObject({
      agent_id: id,
      orbit: { required: true, status: "needs_run", available: true },
      estimate: { samples: 6, scenarios: 1, basis: "suite_size" },
      blocked: null,
    });
    expect(await evals(id)).toMatchObject({ evals: [] });
  });
});

describe("the agent's scenarios as an Orbit suite (AB-21)", () => {
  it("freezes the graded scenarios into the Job's ConfigMap and passes when enough pass", async () => {
    await siteMinimum(50);
    const id = await draft();
    const a = await scenario(id, "One", "Expected one");
    const b = await scenario(id, "Two", "Expected two");
    await scenario(id, "Ungraded");
    jobResult = {
      log: report({
        agent_scenarios: suite([
          { id: a, status: "passed" },
          { id: b, status: "failed" },
        ]),
      }),
      outcome: "Complete",
    };
    const res = await publish(id);
    expect(res.status, JSON.stringify(res.json)).toBe(202);
    await settled();
    const { evals: list } = await evals(id);
    expect(list[0]).toMatchObject({
      status: "passed",
      version: 1,
      scenarios: { total: 2, scored: 2, failed: 1 },
      estimate: { samples: 7, scenarios: 2 },
    });
    const row = await h.admin.query<{ scenario_ids: string[] }>(
      `SELECT scenario_ids FROM orbit_evals WHERE id = $1`,
      [list[0].id],
    );
    expect([...(row.rows[0]?.scenario_ids ?? [])]).toEqual([a, b]);
    const map = (kube.all("ConfigMap") as unknown as Map[]).find(
      (m) => m.metadata.name === `orbit-eval-${list[0].id}`,
    );
    const file = JSON.parse(map?.data["scenarios.json"] ?? "{}") as {
      suite: string;
      scenarios: { id: string; prompt: string; expected: string }[];
    };
    expect(file.suite).toBe("agent-scenarios");
    expect(file.scenarios.map((s) => s.id)).toEqual([a, b]);
    const job = (kube.all("Job") as unknown as Job[]).find(
      (j) => j.metadata.name === `orbit-eval-${list[0].id}`,
    );
    expect(job?.spec.template.spec.containers[0]?.args).toEqual([
      "--orbit-yaml",
      "/input/agent.yaml",
      "--output",
      "/output/result.json",
      "--scenarios",
      "/input/scenarios.json",
    ]);
  });

  it("refuses below the minimum with the failing scenarios listed, and errors on a missing one", async () => {
    await siteMinimum(80);
    const id = await draft();
    const a = await scenario(id, "One", "Expected one");
    const b = await scenario(id, "Two", "Expected two");
    jobResult = {
      log: report({
        agent_scenarios: suite([
          { id: a, status: "passed" },
          { id: b, status: "failed" },
        ]),
      }),
      outcome: "Complete",
    };
    expect((await publish(id)).status).toBe(202);
    await settled();
    expect((await evals(id)).evals[0]).toMatchObject({ status: "blocked", version: null });
    const again = await publish(id);
    expect(again.status, JSON.stringify(again.json)).toBe(422);
    expect(again.json).toMatchObject({
      code: "orbit_below_minimum",
      score: 100,
      scenarioScore: 50,
      failures: { agentScenarios: [b] },
    });

    jobResult = {
      log: report({ agent_scenarios: suite([{ id: a, status: "passed" }]) }),
      outcome: "Complete",
    };
    const rerun = await builder.request(
      "POST",
      `/v1/agents/${id}/publish`,
      { confirmOrbit: true, rerun: true },
      ANY,
    );
    expect(rerun.status, JSON.stringify(rerun.json)).toBe(202);
    await settled();
    expect((await evals(id)).evals[0]).toMatchObject({ status: "errored", version: null });
  });
});
