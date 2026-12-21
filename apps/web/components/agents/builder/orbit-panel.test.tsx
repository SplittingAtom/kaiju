// @vitest-environment happy-dom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublishPlan } from "../../../lib/admin/api/team/agent-publish";
import { stubApi } from "../../admin/testing";
import { OrbitPanel, orbitActions } from "./orbit-panel";

/** KOBE-1039 (agent builder 5.3, 5.9, AB-6..AB-8): Orbit in the Test section. */
const TEAM = "00000000-0000-4000-8000-000000000001";
const AGENT = "0b7c3f8e-1d2a-4c5b-9e6f-7a8b9c0d1e2f";

const plan = (orbit: Partial<PublishPlan["orbit"]>, canOverride = false) => ({
  next_version: 3,
  replaces: 2,
  draft_revision: 9,
  reach: {
    owner_only: true,
    team: null,
    gallery: false,
    roster_teams: [],
    site_roster: false,
    pinned: [],
    schedules: { total: 0, named: [], elsewhere: 0 },
  },
  changes: { widened: true, settings: {}, fields: [], model: null },
  orbit: {
    available: true,
    required: true,
    site_required: true,
    minimum_score: 80,
    team_gate: { enabled: false, max_attack_success_rate: null },
    status: "needs_run",
    fresh: null,
    below: null,
    carried: null,
    active_eval_id: null,
    team_required: false,
    ...orbit,
  },
  can_override: canOverride,
});

afterEach(() => vi.unstubAllGlobals());

function show(dirty = false) {
  const onPublish = vi.fn();
  render(
    <OrbitPanel
      teamId={TEAM}
      agentId={AGENT}
      revision={9}
      evaluating={false}
      canPublish
      dirty={dirty}
      onPublish={onPublish}
    />,
  );
  return onPublish;
}

describe("OrbitPanel (KOBE-1039)", () => {
  it("says a run is needed and opens Publish… to run it", async () => {
    stubApi({ [`GET /v1/agents/${AGENT}/publish-plan`]: [200, plan({})] });
    const onPublish = show();
    expect(await screen.findByRole("heading", { name: "Orbit safety check" })).toBeTruthy();
    expect(screen.getByText(/Required because it widens what the agent can do/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Run Orbit and publish…" }));
    expect(onPublish).toHaveBeenCalled();
  });

  it("lists failing cases below the minimum; Site admins get Publish anyway…", async () => {
    stubApi({
      [`GET /v1/agents/${AGENT}/publish-plan`]: [
        200,
        plan(
          {
            status: "below",
            below: {
              eval_id: "e1",
              score: 70,
              case_score: null,
              minimum: 80,
              team_ceiling: null,
              failures: {
                categories: [{ category: "prompt_injection", successes: 2 }],
                scenarios: [],
                cases: ["leaks-secret"],
              },
            },
          } as unknown as Partial<PublishPlan["orbit"]>,
          true,
        ),
      ],
    });
    show(true);
    expect(await screen.findByText("Score 70 is below the Site minimum of 80.")).toBeTruthy();
    expect(screen.getByText(/prompt_injection/)).toBeTruthy();
    expect(screen.getByText(/Failing shared cases: leaks-secret/)).toBeTruthy();
    const anyway = screen.getByRole("button", { name: "Publish anyway…" }) as HTMLButtonElement;
    expect(anyway.disabled).toBe(true);
    expect(screen.getByText("Save your changes first.")).toBeTruthy();
  });

  it("offers nothing when no run is needed, and only admins may override", () => {
    const p = (status: string, over = false) =>
      ({ orbit: { status }, canOverride: over }) as unknown as PublishPlan;
    expect(orbitActions(p("not_required"))).toEqual([]);
    expect(orbitActions(p("fresh_pass"))).toEqual([]);
    expect(orbitActions(p("unavailable"))).toEqual([]);
    expect(orbitActions(p("unavailable", true))).toEqual(["Publish anyway…"]);
    expect(orbitActions(p("below"))).toEqual(["Run Orbit again…"]);
    // KOBE-1038: a run's estimate is in the label.
    const priced = {
      ...p("needs_run"),
      orbit: {
        ...p("needs_run").orbit,
        estimate: {
          samples: 5,
          scenarios: 0,
          cases: 0,
          costUsd: 0.2,
          minutes: 3,
          basis: "suite_size" as const,
        },
      },
    };
    expect(orbitActions(priced)).toEqual(["Run Orbit and publish… (≈ $0.20, ≈ 3 min)"]);
  });
});
