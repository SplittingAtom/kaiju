// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoAxeViolations } from "../../lib/testing/axe";
import { orbitEstimateText } from "../../lib/agents/orbit-api";
import { forbidNativeConfirm, renderTeam, stubApi } from "../admin/testing";
import { orbitCheckVersion } from "./roster-actions";
import { page, row } from "./roster-fixtures";
import { BUILDER, Page, ROSTER, rowAction } from "./roster-testing";

/**
 * Run Orbit on vN from the Agents page (KOBE-1038, Agent builder 5.9 Assignment, AB-20): an
 * Assign or Propose refused because the version has no passing Orbit check offers a run of that
 * version with its estimate, and starts it only on Run (confirmed). Accessible (axe).
 */
beforeEach(() => {
  forbidNativeConfirm();
  localStorage.clear();
  window.history.replaceState(null, "", "/agents");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const OWN = row({
  agentId: "p-1",
  reach: [],
  actions: { edit: true, assignTeam: "direct", assignSite: "propose", withdrawTeam: false },
});

const REFUSED = [
  409,
  {
    code: "orbit_check_required",
    message:
      "v2 has no passing Orbit check under the Site minimum. Run Orbit on v2, then try again.",
    version: 2,
  },
] as const;

const ESTIMATE = {
  version: 2,
  cleared: false,
  available: true,
  minimum_score: 80,
  estimate: { samples: 7, scenarios: 2, cases: 0, cost_usd: 0.12, minutes: 4, basis: "suite_size" },
};

describe("Run Orbit on vN (KOBE-1038)", () => {
  it("offers the run with its estimate after a refused Assign and starts it confirmed", async () => {
    const calls = stubApi({
      [ROSTER("personal")]: [200, page("personal", [OWN])],
      "POST /v1/agents/p-1/assignments": [...REFUSED],
      "GET /v1/agents/p-1/versions/2/orbit-estimate": [200, ESTIMATE],
      "POST /v1/agents/p-1/versions/2/orbit": [202, { eval: { id: "e-1", status: "pending" } }],
    });
    renderTeam(<Page />, BUILDER);
    await rowAction("Notes", "Assign to Finance");
    const dialog = await screen.findByRole("dialog", { name: "Run Orbit on Notes v2" });
    await within(dialog).findByText(/It also runs 2 of the agent's test scenarios\./);
    expect(dialog.textContent).toContain("charged to your budget in Finance");
    await expectNoAxeViolations(dialog);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Run Orbit on v2 (≈ $0.12, ≈ 4 min)" }),
    );
    expect(
      await screen.findByText(
        "Orbit is checking Notes v2. When it passes, assign or propose it again.",
      ),
    ).toBeTruthy();
    const run = calls.find((c) => c.method === "POST" && c.url.endsWith("/versions/2/orbit"));
    expect(JSON.parse(String(run?.body))).toEqual({ confirmOrbit: true });
  });

  it("runs nothing when the version already passed, or the site has no evaluator", async () => {
    const calls = stubApi({
      [ROSTER("personal")]: [200, page("personal", [OWN])],
      "POST /v1/agents/p-1/assignments": [...REFUSED],
      "GET /v1/agents/p-1/versions/2/orbit-estimate": [
        200,
        { ...ESTIMATE, available: false, estimate: null },
      ],
    });
    renderTeam(<Page />, BUILDER);
    await rowAction("Notes", "Propose to the site");
    const dialog = await screen.findByRole("dialog", { name: "Run Orbit on Notes v2" });
    await within(dialog).findByText(/This site can't run Orbit/);
    expect(within(dialog).queryByRole("button", { name: /Run Orbit on v2/ })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.some((c) => c.url.endsWith("/versions/2/orbit"))).toBe(false);
  });
});

describe("helpers", () => {
  it("reads the version from an orbit_check_required refusal only", () => {
    expect(orbitCheckVersion({ code: "orbit_check_required", details: { version: 3 } })).toBe(3);
    expect(orbitCheckVersion({ code: "orbit_check_required" })).toBeNull();
    expect(orbitCheckVersion({ code: "agent_bound_to_team", details: { version: 3 } })).toBeNull();
  });
  it("words the estimate", () => {
    expect(orbitEstimateText({ costUsd: 0.123, minutes: 4 })).toBe("≈ $0.12, ≈ 4 min");
    expect(orbitEstimateText({ costUsd: 0.001, minutes: 1 })).toBe("≈ $0.01, ≈ 1 min");
    expect(orbitEstimateText({ costUsd: null, minutes: 6 })).toBe("unpriced, ≈ 6 min");
  });
});
