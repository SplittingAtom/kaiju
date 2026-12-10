// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSession } from "../../lib/chat/session";
import { ChatSessionContext } from "./kaiju-runtime";
import { SkillEvalCard, evalCallOf } from "./skill-eval-card";
import type * as EvalsApiModule from "../../lib/skills/evals-api";

type EvalsApi = typeof EvalsApiModule;

/**
 * KOBE-962 ac-2 (skill builder SB-14): under the agent's run_skill_draft_eval call the member sees
 * the server's estimate for the draft and starts the eval with Run; nothing starts without it.
 */
const api = vi.hoisted(() => ({
  getDraft: vi.fn(),
  estimateDraftEval: vi.fn(),
  startDraftEval: vi.fn(),
}));
vi.mock("../../lib/skills/drafts-api", () => ({ getDraft: api.getDraft }));
vi.mock("../../lib/skills/evals-api", async (load) => ({
  ...(await load<EvalsApi>()),
  estimateDraftEval: api.estimateDraftEval,
  startDraftEval: api.startDraftEval,
}));

const DRAFT = "7a1e2b3c-4d5e-4f60-8a71-92b3c4d5e6f7";
const ok = <T,>(data: T) => Promise.resolve({ ok: true, status: 200, data });

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

function show(args: unknown, done = true) {
  return render(
    <ChatSessionContext.Provider value={{ teamId: "team-1" } as unknown as ChatSession}>
      <SkillEvalCard args={args} done={done} />
    </ChatSessionContext.Provider>,
  );
}

describe("SkillEvalCard (KOBE-962)", () => {
  it("shows the server's estimate and starts the eval only on Run", async () => {
    api.getDraft.mockReturnValue(ok({ draft: { name: "weekly-report" }, files: [] }));
    api.estimateDraftEval.mockReturnValue(
      ok({
        estimate: { executions: 4, costUsd: 0.12, minutes: 3, basis: "own_history" },
        runModel: { requested: null, used: "kimi", fellBack: false },
        blocked: null,
        rev: 5,
      }),
    );
    api.startDraftEval.mockReturnValue(ok({ evalRunId: "e1" }));
    show({ draft_id: DRAFT });
    expect(await screen.findByText(/Run evals of weekly-report/)).toBeTruthy();
    expect(screen.getByText("≈ $0.12, ≈ 3 min · 4 runs")).toBeTruthy();
    expect(api.estimateDraftEval).toHaveBeenCalledWith("team-1", DRAFT, "full");
    expect(api.startDraftEval).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Run" }));
    // What runs is what was estimated: the Run names the estimated revision and run count.
    await waitFor(() =>
      expect(api.startDraftEval).toHaveBeenCalledWith("team-1", DRAFT, "full", {
        rev: 5,
        executions: 4,
      }),
    );
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
  });

  it("shows the new estimate when the draft changed since, and runs only on a second click", async () => {
    api.getDraft.mockReturnValue(ok({ draft: { name: "weekly-report" }, files: [] }));
    const view = (rev: number, executions: number) =>
      ok({
        estimate: { executions, costUsd: 0.1, minutes: 1, basis: "own_history" },
        runModel: { requested: null, used: "kimi", fellBack: false },
        blocked: null,
        rev,
      });
    api.estimateDraftEval.mockReturnValueOnce(view(5, 2)).mockReturnValue(view(6, 4));
    api.startDraftEval.mockReturnValueOnce(
      Promise.resolve({
        ok: false,
        status: 409,
        error: { status: 409, code: "estimate_stale", message: "changed" },
      }),
    );
    show({ draft_id: DRAFT });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Run" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(await screen.findByText("≈ $0.10, ≈ 1 min · 4 runs")).toBeTruthy();
    expect(api.startDraftEval).toHaveBeenCalledTimes(1);
    api.startDraftEval.mockReturnValue(ok({ evalRunId: "e2" }));
    await user.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() =>
      expect(api.startDraftEval).toHaveBeenLastCalledWith("team-1", DRAFT, "full", {
        rev: 6,
        executions: 4,
      }),
    );
  });

  it("can't run when a budget blocks it, and shows nothing for a call still going or malformed", async () => {
    api.getDraft.mockReturnValue(ok({ draft: { name: "weekly-report" }, files: [] }));
    api.estimateDraftEval.mockReturnValue(
      ok({
        estimate: { executions: 2, costUsd: null, minutes: null, basis: "none" },
        runModel: { requested: null, used: "kimi", fellBack: false },
        blocked: { code: "budget", message: "Your budget is used up." },
      }),
    );
    show({ draft_id: DRAFT, mode: "with_only" });
    expect(await screen.findByText("Your budget is used up.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const pending = show({ draft_id: DRAFT }, false);
    expect(pending.container.textContent).toBe("");
    expect(evalCallOf({ draft_id: "../x" })).toBeUndefined();
    expect(evalCallOf(null)).toBeUndefined();
    expect(evalCallOf({ draft_id: DRAFT, mode: "x" })).toEqual({ draftId: DRAFT, mode: "full" });
  });
});
