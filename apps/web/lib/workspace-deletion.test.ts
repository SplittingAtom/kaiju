// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BLOCKERS,
  WORKSPACE_STATE_EVENT,
  announceWorkspaceState,
  deletionDate,
  matchesTeamFilter,
  teamStateLabel,
} from "./workspace-deletion";

describe("teamStateLabel (Site console › Teams state column)", () => {
  it("names every state, with the end date and the step", () => {
    expect(teamStateLabel({ state: "active" })).toBe("Active");
    expect(teamStateLabel({})).toBe("Active");
    expect(teamStateLabel({ state: "active", deletionRequested: true })).toBe("Deletion requested");
    expect(
      teamStateLabel({ state: "pending_deletion", deleteAfter: "2026-12-29T10:00:00.000Z" }),
    ).toBe(`Pending deletion until ${deletionDate("2026-12-29T10:00:00.000Z")}`);
    expect(teamStateLabel({ state: "deleting", deletionStep: "threads" })).toBe(
      "Deleting (threads)",
    );
    expect(teamStateLabel({ state: "deleting" })).toBe("Deleting");
    expect(teamStateLabel({ state: "deleted" })).toBe("Deleted");
  });
});

describe("matchesTeamFilter (the Deleted filter)", () => {
  it("lists deleted Workspaces only under Deleted", () => {
    expect(matchesTeamFilter({ state: "active" }, "current")).toBe(true);
    expect(matchesTeamFilter({ state: "pending_deletion" }, "current")).toBe(true);
    expect(matchesTeamFilter({ state: "deleting" }, "current")).toBe(true);
    expect(matchesTeamFilter({ state: "deleted" }, "current")).toBe(false);
    expect(matchesTeamFilter({ state: "deleted" }, "deleted")).toBe(true);
    expect(matchesTeamFilter({ state: "pending_deletion" }, "pending")).toBe(true);
    expect(matchesTeamFilter({ state: "active", deletionRequested: true }, "pending")).toBe(true);
    expect(matchesTeamFilter({ state: "active" }, "pending")).toBe(false);
    expect(matchesTeamFilter({}, "current")).toBe(true);
  });
});

describe("BLOCKERS", () => {
  it("links each blocker to where it is resolved", () => {
    expect(BLOCKERS.legal_hold.href).toBe("/admin/site/legal-hold");
    expect(BLOCKERS.last_workspace.text).toMatch(/last workspace/i);
    expect(BLOCKERS.registry_team.text).toMatch(/Registry/);
  });
});

describe("announceWorkspaceState", () => {
  afterEach(() => vi.restoreAllMocks());

  it("tells the page a Workspace turned read-only", () => {
    const heard = vi.fn();
    window.addEventListener(WORKSPACE_STATE_EVENT, heard);
    announceWorkspaceState();
    window.removeEventListener(WORKSPACE_STATE_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
