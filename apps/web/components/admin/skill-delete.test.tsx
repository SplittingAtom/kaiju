// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillAdminPage } from "./team/skill-editor/skill-admin-page";
import { SkillsPage } from "./team/skill-editor/skills-page";
import { answerConfirm, forbidNativeConfirm, renderTeam, stubApi, summary } from "./testing";

/**
 * KOBE-992: Workspace admins delete (retire) a team skill from the skills list or its page, after
 * a confirmation naming the skill, its versions and who uses it; Recently deleted restores one for
 * 30 days, and says why not while another skill holds the name.
 */
beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ADMIN = { permissions: ["team.skills.review", "team.skills.installs.manage"] };

const SKILL = {
  id: "s-1",
  scope: "team",
  slug: "lake-query",
  description: "Queries the lake.",
  latest_version: 2,
  latest_semver: "0.2.0",
  owner_user_id: "u-me",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
};

const PREVIEW = {
  slug: "lake-query",
  archived: false,
  access: "default_on",
  versions: ["0.2.0", "0.1.0"],
  members_on: 0,
  members_off: 2,
  promotion_open: false,
  agents: [
    { id: "a-1", scope: "team", name: "Analyst", via: "named", in_draft: false },
    { id: "a-2", scope: "team", name: "Scout", via: null, in_draft: true },
  ],
};

const DELETED = {
  id: "s-9",
  slug: "old-skill",
  description: "Gone.",
  latest_semver: "1.0.0",
  deleted_at: "2026-12-14T10:00:00Z",
  restore_until: "2027-01-13T10:00:00Z",
  name_taken: false,
};

describe("delete a team skill from the list", () => {
  it("asks with the versions and who uses it, deletes, and lists it under Recently deleted", async () => {
    const calls = stubApi({
      "GET /v1/skills?scope=team": [
        [200, { skills: [SKILL] }],
        [200, { skills: [] }],
      ],
      "GET /v1/skills/deleted": [
        [200, { skills: [] }],
        [200, { skills: [{ ...DELETED, id: "s-1", slug: "lake-query" }] }],
      ],
      "GET /v1/skills/s-1/delete-preview": [200, PREVIEW],
      "DELETE /v1/skills/s-1": [200, { deleted: true, default_skill_installed: null }],
    } as never);
    renderTeam(<SkillsPage />, ADMIN);
    await userEvent.click(await screen.findByRole("button", { name: "Delete lake-query" }));
    const asked = await answerConfirm(/Delete lake-query\?/, "Delete skill");
    expect(asked).toContain("2 versions (0.2.0, 0.1.0)");
    expect(asked).toContain("On by default");
    expect(asked).toContain("2 members turned it off; their choices are dropped.");
    expect(asked).toContain("Used by Analyst, Scout (draft).");
    expect(asked).toContain("restore it, archived, for 30 days");
    expect(await screen.findByText(/Deleted lake-query\. Restore it within 30 days/)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Restore lake-query" })).toBeTruthy(),
    );
    expect(summary(calls)).toContain("DELETE /v1/skills/s-1");
  });

  it("deletes nothing when the admin cancels", async () => {
    const calls = stubApi({
      "GET /v1/skills?scope=team": [200, { skills: [SKILL] }],
      "GET /v1/skills/deleted": [200, { skills: [] }],
      "GET /v1/skills/s-1/delete-preview": [200, PREVIEW],
    } as never);
    renderTeam(<SkillsPage />, ADMIN);
    await userEvent.click(await screen.findByRole("button", { name: "Delete lake-query" }));
    await answerConfirm(/Delete lake-query\?/, "Cancel");
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("says a promotion is open instead of asking", async () => {
    const calls = stubApi({
      "GET /v1/skills?scope=team": [200, { skills: [SKILL] }],
      "GET /v1/skills/deleted": [200, { skills: [] }],
      "GET /v1/skills/s-1/delete-preview": [200, { ...PREVIEW, promotion_open: true }],
    } as never);
    renderTeam(<SkillsPage />, ADMIN);
    await userEvent.click(await screen.findByRole("button", { name: "Delete lake-query" }));
    expect(
      await screen.findByText(/A promotion of this skill to the Site Catalog is open/),
    ).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("restores a deleted skill, and says why not while its name is taken", async () => {
    const calls = stubApi({
      "GET /v1/skills?scope=team": [200, { skills: [] }],
      "GET /v1/skills/deleted": [
        [
          200,
          {
            skills: [DELETED, { ...DELETED, id: "s-8", slug: "taken-name", name_taken: true }],
          },
        ],
        [200, { skills: [] }],
      ],
      "POST /v1/skills/deleted/s-9/restore": [200, { skill: { ...SKILL, id: "s-9" } }],
    } as never);
    renderTeam(<SkillsPage />, ADMIN);
    const region = await screen.findByRole("region", { name: "Recently deleted" });
    const taken = await within(region).findByRole("button", { name: /Restore taken-name/ });
    expect(taken.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(region).getByText(/Can't be restored: Another skill has this name now/),
    ).toBeTruthy();
    await userEvent.click(within(region).getByRole("button", { name: /Restore old-skill/ }));
    expect(await screen.findByText(/Restored old-skill, archived/)).toBeTruthy();
    expect(summary(calls)).toContain("POST /v1/skills/deleted/s-9/restore");
  });

  it("offers neither Delete nor Recently deleted to Builders", async () => {
    const calls = stubApi({ "GET /v1/skills?scope=team": [200, { skills: [SKILL] }] } as never);
    renderTeam(<SkillsPage />, { role: "contributor", permissions: [] });
    await screen.findByRole("link", { name: "lake-query" });
    expect(screen.queryByRole("button", { name: "Delete lake-query" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Recently deleted" })).toBeNull();
    expect(summary(calls)).not.toContain("GET /v1/skills/deleted");
  });
});

describe("delete a team skill from its page", () => {
  it("deletes after the confirmation and goes back to the list", async () => {
    const assign = vi.fn();
    vi.spyOn(window, "location", "get").mockReturnValue({
      ...window.location,
      assign,
    } as Location);
    const calls = stubApi({
      "GET /v1/skills/s-1": [200, { skill: SKILL }],
      "GET /v1/skills/s-1/reach": [
        200,
        { offer_to_all: false, access: "available", approved: true, agents: [] },
      ],
      "GET /v1/skills/s-1/usage": [200, { uses: 0, last_used_at: null, agents: [] }],
      "GET /v1/skill-evals?scope=team&skill_id=s-1": [200, { evals: [] }],
      "GET /v1/skills/s-1/catalog-copy": [200, { catalog_copy: null, freed_name_default: null }],
      "GET /v1/skills/s-1/delete-preview": [
        200,
        { ...PREVIEW, agents: [], members_off: 0, access: "available" },
      ],
      "DELETE /v1/skills/s-1": [200, { deleted: true, default_skill_installed: null }],
    } as never);
    renderTeam(<SkillAdminPage skillId="s-1" />, ADMIN);
    await userEvent.click(await screen.findByRole("button", { name: "Delete skill" }));
    const asked = await answerConfirm(/Delete lake-query\?/, "Delete skill");
    expect(asked).toContain("No agent uses it.");
    expect(asked).toContain("No member turned it on or off.");
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/admin/team/skills"));
    expect(summary(calls)).toContain("DELETE /v1/skills/s-1");
  });
});
