// @vitest-environment happy-dom
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stubApi } from "../../admin/testing";
import { ScenariosPanel } from "./scenarios-panel";

/**
 * KOBE-1039 (agent builder 5.7, AB-6, AB-20, AB-21): the Test section's Scenarios. The list, add
 * and edit, Save as scenario from the test chat, Run all with the estimate first and Run sending
 * it back, Compare with the published version side by side, and the results per scenario.
 */
const TEAM = "00000000-0000-4000-8000-000000000001";
const AGENT = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const ME = "1b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const S1 = "2b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const RUN = "3b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const THREAD = "4b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const BASE = `/v1/agents/${AGENT}/scenarios`;

const scenario = {
  id: S1,
  title: "Greets",
  prompt: "Say hello",
  expected: "A short friendly hello",
  position: 0,
  updated_at: "2026-12-20T10:00:00.000Z",
};
const list = (scenarios: unknown[]) => [200, { scenarios, max: 25, can_edit: true }] as const;
const estimate = (executions: number, compare: number | null) =>
  [
    200,
    {
      estimate: { executions, cost_usd: 0.12, minutes: 2, basis: "own_history" },
      revision: 7,
      compare_version: compare,
      blocked: null,
    },
  ] as const;
const run = (status: string) => ({
  id: RUN,
  requested_by: ME,
  draft_revision: 7,
  compare_version: 2,
  status,
  scenarios: [{ id: S1, title: "Greets", prompt: "Say hello", expected: null }],
  estimate: null,
  progress: { done: status === "completed" ? 2 : 0, total: 2 },
  totals:
    status === "completed"
      ? { passed: 1, failed: 1, errors: 0, executions: 2, cost_usd: 0.1 }
      : null,
  failure: null,
  started_at: "2026-12-20T10:00:00.000Z",
  finished_at: status === "completed" ? "2026-12-20T10:01:00.000Z" : null,
});
const result = (side: string, verdict: string, tested: number) => ({
  scenario_id: S1,
  side,
  state: "done",
  thread_id: null,
  tested,
  outcome: "completed",
  reply: `Hello from ${side}`,
  tool_calls: [{ tool: "write", outcome: "skipped" }],
  verdict,
  verdict_reason: verdict === "pass" ? "Friendly" : "Too long",
  tokens_in: 10,
  tokens_out: 5,
  cost_usd: 0.05,
  judge_cost_usd: 0,
});

afterEach(() => vi.unstubAllGlobals());

function renderPanel(testThreadId: string | null = null, currentVersion: number | null = 2) {
  return render(
    <ScenariosPanel
      teamId={TEAM}
      agent={{ id: AGENT, revision: 7, currentVersion }}
      viewerId={ME}
      testThreadId={testThreadId}
    />,
  );
}

describe("ScenariosPanel (KOBE-1039)", () => {
  it("lists scenarios and adds one (each change reads the list again)", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [list([]), list([scenario])],
      [`POST ${BASE}`]: [201, { scenario, revision: 8 }],
      [`GET ${BASE}/runs`]: [200, { runs: [] }],
    });
    const user = userEvent.setup();
    const { container } = renderPanel();
    expect(await screen.findByText(/No scenarios yet/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add scenario" }));
    const form = screen.getByRole("form", { name: "New scenario" });
    await user.type(within(form).getByLabelText(/Title/), "Greets");
    await user.type(within(form).getByLabelText(/Prompt/), "Say hello");
    await user.click(within(form).getByRole("button", { name: "Save scenario" }));
    expect(await screen.findByText("Say hello")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST" && c.url === BASE);
    expect(JSON.parse(String(post?.body))).toEqual({ title: "Greets", prompt: "Say hello" });
    const results = await axe.run(container);
    expect(results.violations).toEqual([]);
  });

  it("reads the list again when the draft's revision moves (Suggest scenarios added some, KOBE-1040)", async () => {
    stubApi({
      [`GET ${BASE}`]: [list([]), list([scenario])],
      [`GET ${BASE}/runs`]: [200, { runs: [] }],
    });
    const props = { teamId: TEAM, viewerId: ME, testThreadId: null };
    const { rerender } = render(
      <ScenariosPanel {...props} agent={{ id: AGENT, revision: 7, currentVersion: 2 }} />,
    );
    expect(await screen.findByText(/No scenarios yet/)).toBeTruthy();
    // The agent's edit_agent_scenarios moved the draft on: the live draft hands the new revision.
    rerender(<ScenariosPanel {...props} agent={{ id: AGENT, revision: 8, currentVersion: 2 }} />);
    expect(await screen.findByText("Say hello")).toBeTruthy();
  });

  it("saves the test chat's last message as a scenario, after the member reads it", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: list([]),
      [`GET ${BASE}/runs`]: [200, { runs: [] }],
      [`POST ${BASE}/from-thread`]: [
        200,
        { scenario: { title: "Summarise", prompt: "Summarise this", expected: null } },
      ],
    });
    const user = userEvent.setup();
    renderPanel(THREAD);
    await user.click(await screen.findByRole("button", { name: "Save test message as scenario" }));
    const form = await screen.findByRole("form", { name: /Save as scenario/ });
    expect((within(form).getByLabelText(/Title/) as HTMLInputElement).value).toBe("Summarise");
    const asked = calls.find((c) => c.url === `${BASE}/from-thread`);
    expect(JSON.parse(String(asked?.body))).toEqual({ thread_id: THREAD });
    // Nothing is saved until Save scenario.
    expect(calls.some((c) => c.method === "POST" && c.url === BASE)).toBe(false);
  });

  it("Run all with Compare: the estimate first, Run sends it back, results side by side", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: list([scenario]),
      [`GET ${BASE}/runs`]: [200, { runs: [] }],
      [`POST ${BASE}/estimate`]: estimate(2, 2),
      [`POST ${BASE}/runs`]: [
        202,
        {
          scenario_run_id: RUN,
          estimate: { executions: 2, cost_usd: 0.12, minutes: 2, basis: "own_history" },
        },
      ],
      [`GET ${BASE}/runs/${RUN}`]: [
        200,
        {
          run: run("completed"),
          results: [result("draft", "pass", 7), result("version", "fail", 2)],
          draft: { current_revision: 7, changed_since: false },
        },
      ],
    });
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole("checkbox", { name: "Compare with v2" }));
    await user.click(screen.getByRole("button", { name: "Run all" }));
    const box = await screen.findByRole("group", { name: "Scenario run estimate" });
    expect(within(box).getByText(/≈ \$0\.12, ≈ 2 min · 2 runs/)).toBeTruthy();
    expect(within(box).getByText(/on the draft and on v2, side by side/)).toBeTruthy();
    // Nothing started before Run.
    expect(calls.some((c) => c.method === "POST" && c.url === `${BASE}/runs`)).toBe(false);
    await user.click(within(box).getByRole("button", { name: "Run" }));
    const started = calls.find((c) => c.method === "POST" && c.url === `${BASE}/runs`);
    expect(JSON.parse(String(started?.body))).toEqual({
      compare_version: 2,
      estimated: { revision: 7, executions: 2 },
    });
    const results = await screen.findByRole("region", { name: "Scenario run results" });
    await waitFor(() => expect(within(results).getByText(/1 passed, 1 failed/)).toBeTruthy());
    expect(within(results).getByText("Draft (revision 7): Pass")).toBeTruthy();
    expect(within(results).getByText("v2: Fail")).toBeTruthy();
    expect(within(results).getAllByText(/write: skipped/)).toHaveLength(2);
  });

  it("asks for a new estimate when the draft moved on (estimate_stale)", async () => {
    stubApi({
      [`GET ${BASE}`]: list([scenario]),
      [`GET ${BASE}/runs`]: [200, { runs: [] }],
      [`POST ${BASE}/estimate`]: estimate(1, null),
      [`POST ${BASE}/runs`]: [409, { code: "estimate_stale", message: "Changed." }],
    });
    const user = userEvent.setup();
    renderPanel(null, null);
    expect(await screen.findByText("Greets")).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Compare/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Run: Greets" }));
    const box = await screen.findByRole("group", { name: "Scenario run estimate" });
    await user.click(await within(box).findByRole("button", { name: "Run" }));
    expect(await within(box).findByRole("alert")).toBeTruthy();
  });
});
