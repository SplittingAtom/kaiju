import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RawBody } from "../../testing/browser.js";
import { SkillEvalBench } from "../../testing/skill-eval-bench.js";

/**
 * KOBE-962 (skill builder SB-14, Chris: "estimate + confirm"): what runs is what was estimated. The
 * estimate names the draft revision; a Run that sends it back is refused (409 `estimate_stale`)
 * once the draft changed (an agent edit added cases), and starts when it still matches. The
 * Workbench's own Run, without `estimated`, is unchanged.
 */
const bench = new SkillEvalBench();
const { f } = bench;

beforeAll(async () => {
  await bench.setup();
});
afterAll(async () => {
  await bench.teardown();
});

const ONE = "cases:\n  - id: one\n    prompt: Close March\n    expect: { triggers: true }\n";
const TWO = `${ONE}  - id: two\n    prompt: Close April\n    expect: { triggers: true }\n`;

describe("Run binds to the estimate (KOBE-962)", () => {
  it("refuses a draft that changed since the estimate, starts the one estimated", async () => {
    const w = await bench.world();
    const b = f.on(0, w.owner);
    const draft = await bench.draftWith(w.owner, "close-helper", ONE, {});
    const first = await b.get(`/v1/skills/drafts/${draft}/evals/estimate?mode=with_only`);
    expect(first.status, JSON.stringify(first.json)).toBe(200);
    const estimated = { rev: first.json.rev as number, executions: 1 };
    expect(first.json.estimate).toMatchObject({ executions: 1 });

    // A second case lands after the member saw the estimate.
    const put = await b.request(
      "PUT",
      `/v1/skills/drafts/${draft}/files/evals/cases.yaml`,
      new RawBody(TWO, "text/plain; charset=utf-8"),
      { "if-match": `"${estimated.rev}"` },
    );
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    const stale = await b.post(`/v1/skills/drafts/${draft}/evals`, {
      mode: "with_only",
      estimated,
    });
    expect([stale.status, stale.json.code]).toEqual([409, "estimate_stale"]);
    expect(stale.json.message).toMatch(/changed since this estimate/);
    // The same count at another revision is refused too, and a new count at this one.
    const moved = { rev: put.json.rev as number, executions: 1 };
    const count = await b.post(`/v1/skills/drafts/${draft}/evals`, {
      mode: "with_only",
      estimated: moved,
    });
    expect(count.json.code).toBe("estimate_stale");
    const { rows } = await f.fx.admin.query(`SELECT 1 FROM skill_eval_runs WHERE team_id = $1`, [
      w.team,
    ]);
    expect(rows).toHaveLength(0);

    const fresh = await b.get(`/v1/skills/drafts/${draft}/evals/estimate?mode=with_only`);
    expect(fresh.json).toMatchObject({ rev: put.json.rev, estimate: { executions: 2 } });
    const started = await b.post(`/v1/skills/drafts/${draft}/evals`, {
      mode: "with_only",
      estimated: { rev: fresh.json.rev, executions: 2 },
    });
    expect(started.status, JSON.stringify(started.json)).toBe(202);
  }, 60_000);
});
