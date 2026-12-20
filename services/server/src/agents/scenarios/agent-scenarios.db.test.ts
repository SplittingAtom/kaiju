import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_SCENARIOS_MAX } from "@kaiju/db";
import { RawBody } from "../../testing/browser.js";
import { SkillEvalBench, type FakeEvalProvider } from "../../testing/skill-eval-bench.js";
import type { Person } from "../../testing/event-stream-fixture.js";
import { AgentScenarioRunner } from "./runner.js";
import { reapAgentScenarios } from "./reaper.js";
import { purgeSkillEvals } from "../../retention/skill-evals.js";

/**
 * Agent builder scenarios (KOBE-1032, spec agent-builder 5.7, AB-6, AB-20, AB-21) end to end
 * against Postgres, the real wire and a scripted eval sandbox: CRUD and the 25 cap, the estimate
 * that must be confirmed before anything is spent, a run on the draft compared with a published
 * version (each execution in its own sandbox, recording what it tested), tool calls listed with
 * their outcomes, cancel, and scenarios travelling with export and import.
 */
const bench = new SkillEvalBench();
const { f, silent } = bench;

beforeAll(async () => {
  await bench.setup();
});
afterAll(async () => {
  await bench.teardown();
});

const markdown = (text: string) => new RawBody(text, "text/markdown; charset=utf-8");

function runnerFor(provider: FakeEvalProvider): AgentScenarioRunner {
  return new AgentScenarioRunner({
    db: f.fx.db,
    runs: f.fx.replica(0).deps.runs,
    provider,
    maxConcurrentPerTeam: 4,
    log: silent,
    tuning: { pollMs: 50, podWaitMs: 5_000, connectWaitMs: 5_000 },
  });
}

async function drive(runner: AgentScenarioRunner, team: string, runId: string): Promise<string> {
  let status: string | undefined;
  await expect
    .poll(
      async () => {
        await runner.sweep();
        const { rows } = await f.fx.admin.query<{ status: string }>(
          `SELECT status FROM agent_scenario_runs WHERE team_id = $1 AND id = $2`,
          [team, runId],
        );
        status = rows[0]?.status;
        return status;
      },
      { timeout: 60_000, interval: 200 },
    )
    .toMatch(/completed|failed|cancelled|budget_stopped/);
  await runner.idle();
  return status ?? "";
}

async function personalAgent(p: Person, name: string): Promise<string> {
  const res = await f.on(0, p).post("/v1/agents", {
    scope: "personal",
    frontmatter: { name },
    prompt: "You help.",
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.agent.id as string;
}

async function addScenario(p: Person, agent: string, n: number, expected?: string) {
  const res = await f.on(0, p).post(`/v1/agents/${agent}/scenarios`, {
    title: `Scenario ${n}`,
    prompt: `Question ${n}?`,
    ...(expected === undefined ? {} : { expected }),
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json.scenario.id as string;
}

describe("scenario CRUD (KOBE-1032)", () => {
  it("adds, edits and removes scenarios, refuses the 26th, and only for editors", async () => {
    const w = await bench.world();
    const agent = await personalAgent(w.owner, "Crud");
    const first = await addScenario(w.owner, agent, 0, "Answers briefly.");
    const edited = await f
      .on(0, w.owner)
      .put(`/v1/agents/${agent}/scenarios/${first}`, { expected: null, title: "Renamed" });
    expect(edited.status).toBe(200);
    expect(edited.json.scenario).toMatchObject({ title: "Renamed", expected: null });
    for (let n = 1; n < AGENT_SCENARIOS_MAX; n++) await addScenario(w.owner, agent, n);
    const refused = await f
      .on(0, w.owner)
      .post(`/v1/agents/${agent}/scenarios`, { title: "One too many", prompt: "?" });
    expect([refused.status, refused.json.code]).toEqual([409, "scenario_limit"]);
    const list = await f.on(0, w.owner).get(`/v1/agents/${agent}/scenarios`);
    expect(list.json.scenarios).toHaveLength(AGENT_SCENARIOS_MAX);
    // Someone else's personal agent does not exist for another member.
    const other = await f.member(w.team);
    expect((await f.on(0, other).get(`/v1/agents/${agent}/scenarios`)).status).toBe(404);
    expect((await f.on(0, w.owner).delete(`/v1/agents/${agent}/scenarios/${first}`)).status).toBe(
      204,
    );
    const { rows } = await f.fx.admin.query<{ target: { change: string } }>(
      `SELECT target FROM audit_log WHERE action = 'agent.scenarios.changed'
        AND target ->> 'agentId' = $1 ORDER BY seq`,
      [agent],
    );
    expect(rows.map((r) => r.target.change).slice(0, 2)).toEqual(["created", "updated"]);
    expect(rows.at(-1)?.target.change).toBe("deleted");
    // No scenario text in the audit.
    expect(JSON.stringify(rows)).not.toContain("Question");
  });

  it("round-trips scenarios through export and import", async () => {
    const w = await bench.world();
    const agent = await personalAgent(w.owner, "Exported");
    await addScenario(w.owner, agent, 1, "Says hello.");
    await addScenario(w.owner, agent, 2);
    const file = await f.on(0, w.owner).get(`/v1/agents/${agent}/export`);
    expect(file.status).toBe(200);
    expect(file.text).toContain("kaiju:");
    expect(file.text).toContain("Question 1?");
    const imported = await f
      .on(0, w.owner)
      .post(
        "/v1/agents?scope=personal&slug=exported-copy",
        markdown(file.text.replace("name: Exported", "name: Exported copy")),
      );
    expect(imported.status, JSON.stringify(imported.json)).toBe(201);
    const copy = await f.on(0, w.owner).get(`/v1/agents/${imported.json.agent.id}/scenarios`);
    expect(
      copy.json.scenarios.map((s: { title: string; expected: string | null }) => [
        s.title,
        s.expected,
      ]),
    ).toEqual([
      ["Scenario 1", "Says hello."],
      ["Scenario 2", null],
    ]);
    // Re-importing a file without scenarios over it keeps them; one with scenarios replaces them.
    const bare = await f
      .on(0, w.owner)
      .request(
        "PUT",
        `/v1/agents/${imported.json.agent.id}`,
        markdown("---\nname: Exported copy\n---\nNew prompt.\n"),
        { "if-match": "*" },
      );
    expect(bare.status, JSON.stringify(bare.json)).toBe(200);
    const kept = await f.on(0, w.owner).get(`/v1/agents/${imported.json.agent.id}/scenarios`);
    expect(kept.json.scenarios).toHaveLength(2);
    // A fork copies them too.
    const fork = await f.on(0, w.owner).post(`/v1/agents/${agent}/fork`, { slug: "forked-sc" });
    expect(fork.status, JSON.stringify(fork.json)).toBe(201);
    const forked = await f.on(0, w.owner).get(`/v1/agents/${fork.json.agent.id}/scenarios`);
    expect(forked.json.scenarios).toHaveLength(2);
  });
});

describe("scenario runs (KOBE-1032)", () => {
  it("needs a confirmed, current estimate before anything runs", async () => {
    const w = await bench.world();
    const agent = await personalAgent(w.owner, "Estimated");
    await addScenario(w.owner, agent, 1);
    const browser = f.on(0, w.owner);
    const noEstimate = await browser.post(`/v1/agents/${agent}/scenarios/runs`, {});
    expect([noEstimate.status, noEstimate.json.code]).toEqual([400, "estimate_required"]);
    const estimate = await browser.post(`/v1/agents/${agent}/scenarios/estimate`, {});
    expect(estimate.status, JSON.stringify(estimate.json)).toBe(200);
    expect(estimate.json).toMatchObject({
      estimate: { executions: 1 },
      // Adding the scenario was a draft revision (KOBE-1032, spec 11 choice 2).
      revision: 2,
      compareVersion: null,
      blocked: null,
    });
    // The draft moves on: the old estimate no longer starts anything.
    await addScenario(w.owner, agent, 2);
    const stale = await browser.post(`/v1/agents/${agent}/scenarios/runs`, {
      estimated: { revision: 2, executions: 1 },
    });
    expect([stale.status, stale.json.code]).toEqual([409, "estimate_stale"]);
    const { rows } = await f.fx.admin.query(
      `SELECT 1 FROM agent_scenario_runs WHERE team_id = $1 AND agent_id = $2`,
      [w.team, agent],
    );
    expect(rows).toEqual([]);
  });

  it("runs each scenario on the draft and the compared version, each in its own sandbox", async () => {
    const w = await bench.world();
    const agent = await personalAgent(w.owner, "Compared");
    const published = await f
      .on(0, w.owner)
      .request("POST", `/v1/agents/${agent}/publish`, {}, { "if-match": "*" });
    expect(published.status, JSON.stringify(published.json)).toBe(201);
    const edit = await f
      .on(0, w.owner)
      .request(
        "PUT",
        `/v1/agents/${agent}`,
        { frontmatter: { name: "Compared" }, prompt: "You help better." },
        { "if-match": "*" },
      );
    expect(edit.status).toBe(200);
    const s1 = await addScenario(w.owner, agent, 1);
    await addScenario(w.owner, agent, 2);
    const browser = f.on(0, w.owner);
    const body = { scenario_ids: [s1], compare_version: 1 };
    const estimate = await browser.post(`/v1/agents/${agent}/scenarios/estimate`, body);
    expect(estimate.json.estimate.executions).toBe(2);
    const provider = bench.provider();
    provider.beforeReply = async (ws, start) => {
      // A call to the member's memory: denied in a scenario run and listed in the result.
      ws.sb.send({
        v: 1,
        type: "policy.check",
        request_id: `r-${start.run_id}`,
        run_id: start.run_id,
        thread_id: start.thread_id,
        tool_call_id: "c1",
        tool: "remember",
        input: { scope: "user", path: "a.md", content: "x" },
      });
      await ws.sb.until(() =>
        ws.sb.frames("policy.result").find((r) => r.request_id === `r-${start.run_id}`),
      );
    };
    const started = await browser.post(`/v1/agents/${agent}/scenarios/runs`, {
      ...body,
      estimated: { revision: estimate.json.revision, executions: 2 },
    });
    expect(started.status, JSON.stringify(started.json)).toBe(202);
    const runId = started.json.scenarioRunId as string;
    expect(await drive(runnerFor(provider), w.team, runId)).toBe("completed");
    expect(provider.created).toHaveLength(2);
    expect([...provider.deleted].sort()).toEqual([...provider.created].sort());
    const read = await browser.get(`/v1/agents/${agent}/scenarios/runs/${runId}`);
    expect(read.status).toBe(200);
    expect(read.json.run).toMatchObject({
      status: "completed",
      draftRevision: estimate.json.revision,
      compareVersion: 1,
      progress: { done: 2, total: 2 },
    });
    const bySide = Object.fromEntries(
      (read.json.results as { side: string }[]).map((r) => [r.side, r]),
    );
    // Each execution records what its run really started on.
    expect(bySide.draft).toMatchObject({
      outcome: "completed",
      tested: estimate.json.revision,
      reply: "Total: 42",
      toolCalls: [{ tool: "remember", outcome: "denied", reason: "eval_run_isolated" }],
    });
    expect(bySide.version).toMatchObject({ outcome: "completed", tested: 1 });
    // The execution threads are eval threads: never in the member's list.
    const list = await browser.get("/v1/threads");
    for (const r of read.json.results as { threadId: string }[])
      expect(JSON.stringify(list.json)).not.toContain(r.threadId);
    const audited = await f.fx.admin.query<{ action: string; target: Record<string, unknown> }>(
      `SELECT action, target FROM audit_log WHERE team_id = $1
         AND action LIKE 'agent.scenarios.run_%' AND target ->> 'scenarioRunId' = $2 ORDER BY seq`,
      [w.team, runId],
    );
    expect(audited.rows.map((r) => r.action)).toEqual([
      "agent.scenarios.run_started",
      "agent.scenarios.run_finished",
    ]);
    expect(audited.rows[0]?.target).toMatchObject({ compareVersion: 1, executions: 2 });
    // The draft is not frozen: the run says when it changed since it started.
    expect(read.json.draft).toEqual({
      currentRevision: estimate.json.revision,
      changedSince: false,
    });
    await addScenario(w.owner, agent, 9);
    const later = await browser.get(`/v1/agents/${agent}/scenarios/runs/${runId}`);
    expect(later.json.draft).toMatchObject({ changedSince: true });
  });

  it("lets the requester cancel a queued run, and the reaper ends a silent execution", async () => {
    const w = await bench.world();
    const agent = await personalAgent(w.owner, "Cancelled");
    await addScenario(w.owner, agent, 1);
    const browser = f.on(0, w.owner);
    const estimate = await browser.post(`/v1/agents/${agent}/scenarios/estimate`, {});
    const started = await browser.post(`/v1/agents/${agent}/scenarios/runs`, {
      estimated: { revision: estimate.json.revision, executions: 1 },
    });
    const runId = started.json.scenarioRunId as string;
    const cancel = await browser.post(`/v1/agents/${agent}/scenarios/runs/${runId}/cancel`, {});
    expect(cancel.status).toBe(200);
    const again = await browser.post(`/v1/agents/${agent}/scenarios/runs/${runId}/cancel`, {});
    expect(again.status).toBe(409);
    const { rows } = await f.fx.admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM agent_scenario_results WHERE scenario_run_id = $1`,
      [runId],
    );
    expect(Number(rows[0]?.n)).toBe(0);
    // A silent execution (its replica died) is recorded as an error by the reaper.
    const estimate2 = await browser.post(`/v1/agents/${agent}/scenarios/estimate`, {});
    const run2 = (
      await browser.post(`/v1/agents/${agent}/scenarios/runs`, {
        estimated: { revision: estimate2.json.revision, executions: 1 },
      })
    ).json.scenarioRunId as string;
    const provider = bench.provider();
    provider.beforeReply = () => new Promise(() => {});
    const runner = runnerFor(provider);
    await expect
      .poll(async () => {
        await runner.sweep();
        const r = await f.fx.admin.query<{ state: string }>(
          `SELECT state FROM agent_scenario_results WHERE scenario_run_id = $1`,
          [run2],
        );
        return r.rows[0]?.state;
      })
      .toBe("running");
    runner.close();
    await f.fx.admin.query(
      `UPDATE agent_scenario_results SET updated_at = now() - interval '10 minutes'
        WHERE scenario_run_id = $1`,
      [run2],
    );
    const reaped = await reapAgentScenarios({
      db: f.fx.db,
      provider,
      runs: f.fx.replica(0).deps.runs,
      log: silent,
    });
    expect(reaped.executions).toBe(1);
    const status = await f.fx.admin.query<{ status: string }>(
      `SELECT status FROM agent_scenario_runs WHERE id = $1`,
      [run2],
    );
    expect(status.rows[0]?.status).toBe("completed");
    const result = await f.fx.admin.query<{ outcome: string }>(
      `SELECT outcome FROM agent_scenario_results WHERE scenario_run_id = $1`,
      [run2],
    );
    expect(result.rows[0]?.outcome).toBe("error");
    // Finished runs follow team retention like skill eval runs, results with them.
    const purged = await purgeSkillEvals(f.fx.db, undefined, w.team, new Date(Date.now() + 60_000));
    expect(purged.runs).toBeGreaterThanOrEqual(2);
    const left = await f.fx.admin.query(
      `SELECT 1 FROM agent_scenario_results WHERE scenario_run_id = ANY($1::uuid[])`,
      [[runId, run2]],
    );
    expect(left.rows).toEqual([]);
  });
});
