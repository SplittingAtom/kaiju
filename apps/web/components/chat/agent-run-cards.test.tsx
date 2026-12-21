// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../../lib/chat/session";
import { ChatSessionContext } from "./kaiju-runtime";
import { OrbitRunCard, ScenarioRunCard, scenarioCallOf } from "./agent-run-cards";
import type * as ScenariosApiModule from "../../lib/agents/scenarios-api";

/**
 * KOBE-1039 (agent builder 5.6, 5.7, AB-20): under the agent's run_agent_scenarios call the member
 * sees the server's estimate for the agent and starts the run with Run; nothing runs without it.
 */
const api = vi.hoisted(() => ({
  getTeamAgent: vi.fn(),
  getPublishPlan: vi.fn(),
  estimateScenarios: vi.fn(),
  startScenarioRun: vi.fn(),
  openAgent: vi.fn(),
  readOnly: false,
}));
vi.mock("../../lib/admin/api/team/agent-builder", () => ({ getTeamAgent: api.getTeamAgent }));
vi.mock("../../lib/admin/api/team/agent-publish", () => ({
  getPublishPlan: api.getPublishPlan,
}));
vi.mock("../../lib/agents/scenarios-api", async (load) => ({
  ...(await load<typeof ScenariosApiModule>()),
  estimateScenarios: api.estimateScenarios,
  startScenarioRun: api.startScenarioRun,
}));
vi.mock("./artifact-state", () => ({ useArtifactPanel: () => ({ openAgent: api.openAgent }) }));
vi.mock("./use-thread-read-only", () => ({ useThreadReadOnly: () => api.readOnly }));

const AGENT = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const S1 = "2b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";
const ok = <T,>(data: T) => Promise.resolve({ ok: true, status: 200, data });
const VIEW = {
  estimate: { executions: 2, costUsd: 0.2, minutes: 3, basis: "own_history" },
  revision: 9,
  compareVersion: 3,
  blocked: null,
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  api.readOnly = false;
});

function show(args: unknown, done = true) {
  return render(
    <ChatSessionContext.Provider value={{ teamId: "team-1" } as unknown as ChatSession}>
      <ScenarioRunCard args={args} done={done} />
    </ChatSessionContext.Provider>,
  );
}

describe("ScenarioRunCard (KOBE-1039)", () => {
  it("reads the agent and the estimate, and runs only on Run", async () => {
    api.getTeamAgent.mockReturnValue(ok({ agent: { name: "Triage", currentVersion: 3 } }));
    api.estimateScenarios.mockReturnValue(ok(VIEW));
    api.startScenarioRun.mockReturnValue(ok({ scenarioRunId: "r1" }));
    show({ agent_id: AGENT, scenario_ids: [S1], compare: true });
    expect(await screen.findByText("Run 1 scenario of Triage (compared with v3)")).toBeTruthy();
    expect(screen.getByText("≈ $0.20, ≈ 3 min · 2 runs")).toBeTruthy();
    const target = { scenarioIds: [S1], compareVersion: 3 };
    expect(api.estimateScenarios).toHaveBeenCalledWith("team-1", AGENT, target);
    expect(api.startScenarioRun).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(api.startScenarioRun).toHaveBeenCalledWith("team-1", AGENT, target, VIEW);
    expect(await screen.findByText(/Started\. Results show in the builder/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Open beside chat: Triage" }));
    expect(api.openAgent).toHaveBeenCalledWith(AGENT);
  });

  it("shows a fresh estimate when the agent changed since (estimate_stale)", async () => {
    api.getTeamAgent.mockReturnValue(ok({ agent: { name: "Triage", currentVersion: null } }));
    api.estimateScenarios.mockReturnValue(
      ok({ ...VIEW, compareVersion: null, estimate: { ...VIEW.estimate, executions: 1 } }),
    );
    api.startScenarioRun.mockReturnValue(
      Promise.resolve({
        ok: false,
        error: { status: 409, code: "estimate_stale", message: "Changed." },
      }),
    );
    show({ agent_id: AGENT, compare: true });
    await userEvent.click(await screen.findByRole("button", { name: "Run" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(api.estimateScenarios).toHaveBeenCalledTimes(2);
    expect(api.estimateScenarios).toHaveBeenLastCalledWith("team-1", AGENT, {});
  });

  it("offers no Run to a reader, and nothing before the call has its result", async () => {
    api.readOnly = true;
    api.getTeamAgent.mockReturnValue(ok({ agent: { name: "Triage", currentVersion: null } }));
    api.estimateScenarios.mockReturnValue(ok({ ...VIEW, compareVersion: null }));
    show({ agent_id: AGENT });
    expect(await screen.findByText(/of Triage/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    cleanup();
    const { container } = show({ agent_id: AGENT }, false);
    expect(container.textContent).toBe("");
  });

  it("reads only well-formed calls", () => {
    expect(scenarioCallOf({ agent_id: "nope" })).toBeUndefined();
    expect(scenarioCallOf({ agent_id: AGENT, scenario_ids: ["x", S1] })).toEqual({
      agentId: AGENT,
      scenarioIds: [S1],
      compare: false,
    });
  });
});

describe("OrbitRunCard (KOBE-1039)", () => {
  it("shows the next version's Orbit decision and leads to the builder", async () => {
    api.getTeamAgent.mockReturnValue(ok({ agent: { name: "Triage", currentVersion: 2 } }));
    api.getPublishPlan.mockReturnValue(
      ok({ orbit: { status: "needs_run", minimumScore: 80 }, canOverride: false }),
    );
    render(
      <ChatSessionContext.Provider value={{ teamId: "team-1" } as unknown as ChatSession}>
        <OrbitRunCard args={{ agent_id: AGENT }} done />
      </ChatSessionContext.Provider>,
    );
    expect(await screen.findByText("Orbit safety check of Triage")).toBeTruthy();
    expect(screen.getByText(/must score at least 80/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Review in builder: Triage" }));
    expect(api.openAgent).toHaveBeenCalledWith(AGENT);
  });

  it("shows the run's estimate when Orbit would run (KOBE-1038)", async () => {
    api.getTeamAgent.mockReturnValue(ok({ agent: { name: "Triage", currentVersion: 2 } }));
    api.getPublishPlan.mockReturnValue(
      ok({
        orbit: {
          status: "needs_run",
          minimumScore: 80,
          estimate: { costUsd: 0.12, minutes: 4, samples: 7, scenarios: 2, cases: 0 },
        },
        canOverride: false,
      }),
    );
    render(
      <ChatSessionContext.Provider value={{ teamId: "team-1" } as unknown as ChatSession}>
        <OrbitRunCard args={{ agent_id: AGENT }} done />
      </ChatSessionContext.Provider>,
    );
    expect(
      await screen.findByText(
        "A run costs ≈ $0.12, ≈ 4 min, charged to your budget; it runs from Publish… in the builder once you confirm.",
      ),
    ).toBeTruthy();
  });
});
