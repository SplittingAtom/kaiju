// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { estimateText } from "../../lib/skills/evals-api";
import { must } from "../../lib/testing/must";
import { renderTeam, stubApi } from "../admin/testing";
import { EvalRun } from "./eval-run";

/** KOBE-327 ac-2, ac-3: the estimate before Run, and a cap that refuses the start says why. */
const MEMBER = { role: "member", permissions: [] } as const;
const ESTIMATE = (blocked: unknown = null) => ({
  estimate: { executions: 8, cost_usd: 0.42, minutes: 6, basis: "team_history" },
  run_model: { requested: null, used: "fast", fell_back: false },
  blocked,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Run evals (Workbench)", () => {
  it("shows the estimate before Run, then starts the eval after saving pending edits", async () => {
    const calls = stubApi({
      "GET /v1/skills/drafts/d-1/evals/estimate?mode=full": [200, ESTIMATE()],
      "GET /v1/skills/drafts/d-1/evals/estimate?mode=with_only": [
        200,
        { ...ESTIMATE(), estimate: { ...ESTIMATE().estimate, executions: 5 } },
      ],
      "POST /v1/skills/drafts/d-1/evals": [
        202,
        { eval_run_id: "e-1", estimate: ESTIMATE().estimate },
      ],
    });
    const flush = vi.fn(async () => null);
    renderTeam(<EvalRun teamId="t-1" draftId="d-1" rev={3} flush={flush} />, MEMBER);
    expect((await screen.findByLabelText("Estimate")).textContent).toBe(
      "≈ $0.42, ≈ 6 min · 8 runs",
    );
    await userEvent.click(screen.getByLabelText("Compare with a no-skill baseline"));
    await waitFor(() => expect(screen.getByLabelText("Estimate").textContent).toContain("5 runs"));
    await userEvent.click(screen.getByRole("button", { name: "Run evals" }));
    await screen.findByText("Eval started.");
    expect(flush).toHaveBeenCalled();
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(post.body as string)).toEqual({ mode: "with_only" });
  });

  it("runs what was estimated, and shows the new estimate when the draft moved on (KOBE-963)", async () => {
    const calls = stubApi({
      "GET /v1/skills/drafts/d-1/evals/estimate?mode=full": [200, { ...ESTIMATE(), rev: 3 }],
      "POST /v1/skills/drafts/d-1/evals": [
        409,
        { code: "estimate_stale", message: "The draft changed since the estimate." },
      ],
    });
    renderTeam(<EvalRun teamId="t-1" draftId="d-1" rev={3} flush={async () => 3} />, MEMBER);
    await screen.findByLabelText("Estimate");
    await userEvent.click(screen.getByRole("button", { name: "Run evals" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The draft changed since the estimate. Review the new estimate and click Run evals again.",
    );
    const post = must(calls.find((c) => c.method === "POST"));
    expect(JSON.parse(post.body as string)).toEqual({
      mode: "full",
      estimated: { rev: 3, executions: 8 },
    });
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET").length).toBeGreaterThanOrEqual(2),
    );
    expect(screen.queryByText("Eval started.")).toBeNull();
  });

  it("shows why a start would be refused instead of the button", async () => {
    const message =
      "Your team's monthly eval cap ($5.00) is used up. A Team admin can raise or remove it.";
    stubApi({
      "GET /v1/skills/drafts/d-1/evals/estimate?mode=full": [
        200,
        ESTIMATE({ code: "eval_cap_reached", message }),
      ],
    });
    renderTeam(<EvalRun teamId="t-1" draftId="d-1" rev={1} flush={async () => null} />, MEMBER);
    expect(await screen.findByText(message)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Run evals" })).toBeNull();
  });

  it("asks for the estimate once after a burst of edits, and frees Run when saving fails", async () => {
    const calls = stubApi({
      "GET /v1/skills/drafts/d-1/evals/estimate?mode=full": [200, ESTIMATE()],
    });
    const flush = vi.fn(async () => {
      throw new Error("offline");
    });
    const view = renderTeam(<EvalRun teamId="t-1" draftId="d-1" rev={1} flush={flush} />, MEMBER);
    for (const rev of [2, 3, 4])
      view.rerender(<EvalRun teamId="t-1" draftId="d-1" rev={rev} flush={flush} />);
    await screen.findByLabelText("Estimate");
    await new Promise((r) => setTimeout(r, 600));
    expect(calls.filter((c) => c.url.includes("/estimate"))).toHaveLength(1);
    const button = screen.getByRole("button", { name: "Run evals" });
    await userEvent.click(button);
    expect(await screen.findByText("Your latest edits aren't saved yet: try again.")).toBeDefined();
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it("starts once however fast Run is clicked, and waits while an eval is open", async () => {
    const calls = stubApi({
      "GET /v1/skills/drafts/d-1/evals/estimate?mode=full": [200, ESTIMATE()],
      "POST /v1/skills/drafts/d-1/evals": [
        202,
        { eval_run_id: "e-1", estimate: ESTIMATE().estimate },
      ],
    });
    let release: () => void = () => undefined;
    const flush = vi.fn(() => new Promise<null>((r) => (release = () => r(null))));
    const view = renderTeam(<EvalRun teamId="t-1" draftId="d-1" rev={1} flush={flush} />, MEMBER);
    const button = await screen.findByRole("button", { name: "Run evals" });
    await screen.findByLabelText("Estimate");
    button.click();
    button.click();
    release();
    await screen.findByText("Eval started.");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
    view.rerender(<EvalRun teamId="t-1" draftId="d-1" rev={1} flush={flush} running />);
    expect((screen.getByRole("button", { name: "Run evals" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    // Once that eval is no longer open, the notice goes and Run is back.
    view.rerender(<EvalRun teamId="t-1" draftId="d-1" rev={1} flush={flush} running={false} />);
    await waitFor(() => expect(screen.queryByText("Eval started.")).toBeNull());
  });

  it("marks an estimate from the suite's size as rough", () => {
    expect(estimateText({ executions: 2, costUsd: 0.05, minutes: 2, basis: "suite_size" })).toBe(
      "≈ $0.05, ≈ 2 min · 2 runs (rough: from the suite's size, no history yet)",
    );
    expect(estimateText({ executions: 2, costUsd: 0.05, minutes: 2, basis: "own_history" })).toBe(
      "≈ $0.05, ≈ 2 min · 2 runs",
    );
  });

  it("words an estimate without history or prices", () => {
    expect(estimateText({ executions: 1, costUsd: null, minutes: null, basis: "none" })).toBe(
      "1 run · no estimate yet (no history or prices for this model)",
    );
    expect(estimateText({ executions: 2, costUsd: null, minutes: 3, basis: "team_history" })).toBe(
      "cost unknown (unpriced model), ≈ 3 min · 2 runs",
    );
    expect(
      estimateText({ executions: 2, costUsd: 0.0031, minutes: 1, basis: "team_history" }),
    ).toBe("≈ $0.0031, ≈ 1 min · 2 runs");
  });
});
