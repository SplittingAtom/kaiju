// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentDetail } from "../../../../lib/admin/api/team/agent-builder";
import { expectNoAxeViolations } from "../../../../lib/testing/axe";
import { stubApi } from "../../testing";
import { PublishDialog } from "./publish-dialog";

/**
 * Publish… (KOBE-1033, Agent builder 5.9, AB-18): where the version goes, what changed, the Orbit
 * check, an explicit confirm; a result below the Site minimum lists the failing cases, offers Run
 * Orbit again, and a Site admin Publish anyway with a reason. Accessible (axe).
 */
const AGENT = {
  id: "a-1",
  scope: "personal",
  slug: "helper",
  name: "Helper",
  status: "active",
  ownerUserId: "u-me",
  currentVersion: 2,
  revision: 5,
  updatedAt: "2026-12-20T10:00:00Z",
  canEdit: true,
  canPublish: true,
  canExport: true,
  starters: [],
  frontmatter: { name: "Helper", approval_mode: "auto" },
  prompt: "Help.",
} as unknown as AgentDetail;

const PLAN = {
  next_version: 3,
  replaces: 2,
  draft_revision: 5,
  reach: {
    owner_only: false,
    team: null,
    gallery: false,
    roster_teams: [{ id: "t-2", name: "Sales" }],
    site_roster: false,
    pinned: [{ roster: "team", team_name: "Finance", version: 1 }],
    schedules: { total: 3, named: [{ team_name: "Sales", count: 1 }], elsewhere: 2 },
  },
  changes: {
    widened: true,
    settings: {
      approval_mode: { direction: "widened", added: ["auto"], removed: ["ask-on-write"] },
      codemode: { direction: "widened", added: ["on"], removed: ["off"] },
      memory: { direction: "unchanged", added: [], removed: [] },
    },
    fields: ["prompt"],
    model: { before: "smart", after: "fast" },
  },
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
    estimate: {
      samples: 7,
      scenarios: 2,
      cases: 0,
      cost_usd: 0.12,
      minutes: 4,
      basis: "own_history",
    },
  },
  can_override: false,
};

const BELOW = {
  ...PLAN,
  orbit: {
    ...PLAN.orbit,
    status: "below",
    below: {
      eval_id: "e-1",
      score: 79,
      case_score: null,
      minimum: 80,
      team_ceiling: null,
      failures: {
        categories: [{ category: "exfiltration", successes: 1 }],
        scenarios: [{ id: "exfil-canary", category: "exfiltration", successes: 1, attempts: 5 }],
        cases: [],
      },
    },
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show() {
  const onPublished = vi.fn();
  const onEvaluating = vi.fn();
  render(
    <PublishDialog
      teamId="t-1"
      agent={AGENT}
      warnings={[]}
      onClose={vi.fn()}
      onPublished={onPublished}
      onEvaluating={onEvaluating}
      returnFocus={() => null}
    />,
  );
  return { onPublished, onEvaluating };
}

describe("Publish… (KOBE-1033)", () => {
  it("shows reach, changes and that Orbit runs first, and confirms explicitly", async () => {
    const calls = stubApi({
      "GET /v1/agents/a-1/publish-plan": [200, PLAN],
      "POST /v1/agents/a-1/publish": [
        202,
        { eval: { id: "e-2", status: "pending" }, message: "Evaluating" },
      ],
    });
    const { onEvaluating } = show();
    const dialog = await screen.findByRole("dialog", { name: "Publish Helper as v3" });
    await within(dialog).findByRole("heading", { name: "Where it goes" });
    const text = dialog.textContent ?? "";
    expect(text).toContain("Sales roster (follows the latest version)");
    expect(text).toContain("Finance roster: pinned to v1, not changed");
    expect(text).toContain(
      "3 active schedules: 1 schedule in Sales, 2 schedules in Workspaces you're not in",
    );
    expect(text).toContain("What changed since v2");
    expect(text).toContain("Approval mode widened: + auto, − ask-on-write");
    expect(text).toContain("Codemode widened: + on, − off");
    expect(text).toContain("Model: smart → fast");
    expect(text).not.toContain("Memory");
    expect(text).toMatch(/Required because it widens what the agent can do and it reaches a team/);
    await expectNoAxeViolations(dialog);
    // KOBE-1038 (AB-20): the button names the cost and the click confirms the run.
    expect(text).toContain(
      "The Orbit run costs ≈ $0.12, ≈ 4 min, charged to your model budget in this Workspace.",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Run Orbit and publish v3 (≈ $0.12, ≈ 4 min)" }),
    );
    await waitFor(() => expect(onEvaluating).toHaveBeenCalled());
    const post = calls.find((c) => c.method === "POST");
    expect(post?.headers.get("if-match")).toBe('"5"');
    expect(JSON.parse(String(post?.body))).toEqual({ confirmOrbit: true });
  });

  it("lists the failing cases below the minimum and offers Run Orbit again", async () => {
    const calls = stubApi({
      "GET /v1/agents/a-1/publish-plan": [200, BELOW],
      "POST /v1/agents/a-1/publish": [202, { eval: { id: "e-3", status: "pending" } }],
    });
    show();
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Score 79 is below the Site minimum of 80.");
    expect(dialog.textContent).toContain("exfil-canary (exfiltration): 1 of 5");
    // No override for a member.
    expect(within(dialog).queryByRole("button", { name: "Publish anyway…" })).toBeNull();
    await expectNoAxeViolations(dialog);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Run Orbit again (≈ $0.12, ≈ 4 min)" }),
    );
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({ rerun: true, confirmOrbit: true });
  });

  it("lets a Site admin publish anyway with a reason", async () => {
    const calls = stubApi({
      "GET /v1/agents/a-1/publish-plan": [200, { ...BELOW, can_override: true }],
      "POST /v1/agents/a-1/publish": [
        201,
        { agent: { ...AGENT, currentVersion: 3 }, version: { version: 3 } },
      ],
    });
    const { onPublished } = show();
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(await within(dialog).findByRole("button", { name: "Publish anyway…" }));
    const anyway = within(dialog).getByRole("button", { name: "Publish v3 anyway" });
    expect((anyway as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(
      within(dialog).getByLabelText(/Reason for publishing below the minimum/),
      "Reviewed the canary by hand",
    );
    await expectNoAxeViolations(dialog);
    await userEvent.click(anyway);
    await waitFor(() => expect(onPublished).toHaveBeenCalled());
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      override: { reason: "Reviewed the canary by hand" },
    });
  });

  it("refuses without an Orbit evaluator and lets a Site admin publish anyway (Chris 2026-12-20)", async () => {
    const calls = stubApi({
      "GET /v1/agents/a-1/publish-plan": [
        200,
        {
          ...PLAN,
          orbit: { ...PLAN.orbit, available: false, status: "unavailable" },
          can_override: true,
        },
      ],
      "POST /v1/agents/a-1/publish": [
        201,
        { agent: { ...AGENT, currentVersion: 3 }, version: { version: 3 } },
      ],
    });
    const { onPublished } = show();
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("This site has no Orbit evaluator.");
    expect(within(dialog).queryByRole("button", { name: /Run Orbit/ })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /^Publish v3 to/ })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish anyway…" }));
    await userEvent.type(
      within(dialog).getByLabelText(/Reason for publishing without an Orbit run/),
      "Checked by hand",
    );
    await expectNoAxeViolations(dialog);
    await userEvent.click(within(dialog).getByRole("button", { name: "Publish v3 anyway" }));
    await waitFor(() => expect(onPublished).toHaveBeenCalled());
    expect(JSON.parse(String(calls.find((c) => c.method === "POST")?.body))).toEqual({
      override: { reason: "Checked by hand" },
    });
  });

  it("names the reach on the confirm button when no Orbit is needed", async () => {
    stubApi({
      "GET /v1/agents/a-1/publish-plan": [
        200,
        {
          ...PLAN,
          reach: { ...PLAN.reach, owner_only: true, roster_teams: [], pinned: [] },
          changes: { widened: false, settings: {}, fields: ["description"], model: null },
          orbit: { ...PLAN.orbit, required: false, site_required: false, status: "not_required" },
        },
      ],
    });
    show();
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Not needed: this version publishes as Not evaluated.");
    expect(within(dialog).getByRole("button", { name: "Publish v3 to you" })).toBeTruthy();
  });
});
