// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeEvalStream } from "../../lib/skills/testing/fake-event-source";
import { TEAM, renderTeam, stubApi } from "../admin/testing";
import { PromotePanel } from "./promote-panel";
import { SkillEvalHistory } from "./skill-eval-history";

/**
 * KOBE-991: promotion's "no scorecard" is answered from the UI. The Promote panel offers Run evals
 * of this version (estimate, confirm, progress, then the preview is checked again), and Evals by
 * version offers the same Run for the latest version.
 */
const SOURCE = { scope: "team" as const, skillId: "s-1", version: 2 };
const PREVIEW = "GET /v1/skills/promotions/preview?scope=team&skillId=s-1&version=2";
const EVALS = "/v1/skills/team/s-1/versions/2/evals";
const ESTIMATE = `GET ${EVALS}/estimate?mode=full`;

const preview = (refusals: { code: string; message: string }[]) => ({
  name: "lake-sql",
  semver: "1.0.1",
  packageHash: "a".repeat(64),
  files: [{ path: "SKILL.md", size: 120 }],
  fixtures: [{ path: "evals/cases.yaml", size: 300 }],
  fromConversation: false,
  newSkill: true,
  scorecard: null,
  scorecardFrom: null,
  verdict: "pass",
  refusals,
});
const NO_SCORECARD = { code: "no_scorecard", message: "Run the full evals of this version first." };
const estimate = (blocked: { code: string; message: string } | null = null) => ({
  estimate: { executions: 8, costUsd: 0.42, minutes: 6, basis: "team_history" },
  runModel: { requested: null, used: "k2", fellBack: false },
  blocked,
  rev: 2,
});
const run = (status: string, done: number) => ({
  id: "e-9",
  subject: { kind: "version", scope: "team", skillId: "s-1", seq: 2 },
  packageHash: "a".repeat(64),
  mode: "full",
  status,
  progress: { done, total: 8 },
  scorecard: null,
  failure: null,
  startedBy: "u-1",
  startedAt: "2026-12-15T10:00:00.000Z",
  finishedAt: null,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Run evals of this version in the Promote panel (KOBE-991)", () => {
  it("estimates, runs after the confirm, shows progress, then checks the preview again", async () => {
    const stream = new FakeEvalStream();
    const calls = stubApi({
      [PREVIEW]: [
        [200, preview([NO_SCORECARD])],
        [200, preview([])],
      ],
      [ESTIMATE]: [200, estimate()],
      [`POST ${EVALS}`]: [202, { evalRunId: "e-9", estimate: estimate().estimate }],
      ["GET /v1/skill-evals/e-9"]: [
        [200, run("running", 3)],
        [200, run("completed", 8)],
        [200, run("completed", 8)],
      ],
    });
    renderTeam(
      <PromotePanel
        teamId={TEAM.id}
        source={SOURCE}
        onDone={() => {}}
        eventSource={stream.factory}
      />,
    );
    const promote = await screen.findByRole("button", { name: "Promote" });
    expect(promote.hasAttribute("disabled")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Run evals of this version" }));
    // The estimate comes first; nothing starts before the confirm.
    expect((await screen.findByLabelText("Estimate")).textContent).toContain("≈ $0.42, ≈ 6 min");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "Run" }));
    const post = calls.find((c) => c.method === "POST");
    expect(post?.url).toBe(EVALS);
    expect(JSON.parse(String(post?.body))).toEqual({
      mode: "full",
      estimated: { rev: 2, executions: 8 },
    });
    expect((await screen.findByText(/Running the evals of this version/)).textContent).toContain(
      "(3 of 8)",
    );
    must(stream.sources[0]).emit("skill.eval.completed", { status: "completed" });
    // The run ended: the preview is read again and now lets the version go.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Promote" }).hasAttribute("disabled")).toBe(false),
    );
    // The end is reported once, though both the first read and the stream saw it.
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.filter((c) => c.url.startsWith("/v1/skills/promotions/preview"))).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Run evals of this version" })).toBeNull();
  });

  it("is offered for a stale scorecard, and not for other refusals", async () => {
    stubApi({
      [PREVIEW]: [
        200,
        preview([{ code: "stale", message: "The scorecard is from another package." }]),
      ],
    });
    renderTeam(<PromotePanel teamId={TEAM.id} source={SOURCE} onDone={() => {}} />);
    expect(await screen.findByRole("button", { name: "Run evals of this version" })).toBeTruthy();
    cleanup();
    stubApi({ [PREVIEW]: [200, preview([{ code: "license", message: "Needs a license." }])] });
    renderTeam(<PromotePanel teamId={TEAM.id} source={SOURCE} onDone={() => {}} />);
    await screen.findByRole("button", { name: "Promote" });
    expect(screen.queryByRole("button", { name: "Run evals of this version" })).toBeNull();
  });

  it("says why when a budget refuses the start, and offers no Run", async () => {
    const calls = stubApi({
      [PREVIEW]: [200, preview([NO_SCORECARD])],
      [ESTIMATE]: [200, estimate({ code: "budget", message: "The team's eval budget is spent." })],
    });
    renderTeam(<PromotePanel teamId={TEAM.id} source={SOURCE} onDone={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Run evals of this version" }));
    expect(await screen.findByText("The team's eval budget is spent.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Run evals of this version" })).toBeTruthy();
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("reads a new estimate when the server says the suite moved on", async () => {
    stubApi({
      [PREVIEW]: [200, preview([NO_SCORECARD])],
      [ESTIMATE]: [200, estimate()],
      [`POST ${EVALS}`]: [409, { code: "estimate_stale", message: "Estimate again." }],
    });
    renderTeam(<PromotePanel teamId={TEAM.id} source={SOURCE} onDone={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Run evals of this version" }));
    await userEvent.click(await screen.findByRole("button", { name: "Run" }));
    const group = screen.getByRole("group", { name: "Run evals of this version" });
    expect((await within(group).findByRole("alert")).textContent).toContain(
      "changed since the estimate",
    );
  });
});

describe("Run evals in Evals by version (KOBE-991)", () => {
  it("runs the latest version's evals and lists the new run", async () => {
    const stream = new FakeEvalStream();
    const calls = stubApi({
      ["GET /v1/skill-evals?scope=team&skill_id=s-1"]: [
        [200, { evals: [] }],
        [200, { evals: [run("running", 0)] }],
      ],
      [ESTIMATE]: [200, estimate()],
      [`POST ${EVALS}`]: [202, { evalRunId: "e-9", estimate: estimate().estimate }],
      ["GET /v1/skill-evals/e-9"]: [200, run("queued", 0)],
    });
    renderTeam(
      <SkillEvalHistory
        teamId={TEAM.id}
        scope="team"
        skillId="s-1"
        semverOf={(seq) => (seq === 2 ? "1.0.1" : undefined)}
        runSeq={2}
        eventSource={stream.factory}
      />,
    );
    await screen.findByText("No saved version of this skill has been evaluated yet.");
    const group = screen.getByRole("group", { name: "Run evals of v1.0.1" });
    await userEvent.click(within(group).getByRole("button", { name: "Run evals of v1.0.1" }));
    await userEvent.click(await within(group).findByRole("button", { name: "Run" }));
    expect(calls.find((c) => c.method === "POST")?.url).toBe(EVALS);
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Running (0 of 8)")).toBeTruthy();
  });

  it("offers no Run without a version to run", async () => {
    stubApi({ ["GET /v1/skill-evals?scope=team&skill_id=s-1"]: [200, { evals: [] }] });
    renderTeam(<SkillEvalHistory teamId={TEAM.id} scope="team" skillId="s-1" />);
    await screen.findByText("No saved version of this skill has been evaluated yet.");
    expect(screen.queryByRole("button", { name: /Run evals/ })).toBeNull();
  });
});

function must<T>(v: T | undefined): T {
  if (v === undefined) throw new Error("missing");
  return v;
}
