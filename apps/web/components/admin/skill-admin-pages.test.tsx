// @vitest-environment happy-dom
import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillAdminPage } from "./team/skill-editor/skill-admin-page";
import { SkillsPage } from "./team/skill-editor/skills-page";
import { answerConfirm, forbidNativeConfirm, renderTeam, stubApi, summary } from "./testing";

/**
 * KOBE-321 (ac-3): the Team console keeps admin views only; skills are written in the Workbench.
 */
beforeEach(forbidNativeConfirm);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SKILL = {
  id: "s-1",
  scope: "team",
  slug: "report-writer",
  description: "Writes reports.",
  latest_version: 2,
  latest_semver: "0.2.0",
  owner_user_id: "u-me",
  created_at: "2026-10-01T10:00:00Z",
  updated_at: "2026-10-02T10:00:00Z",
};

describe("Team console skills (admin view)", () => {
  it("lists team skills with links to their admin view, and sends authors to the Workbench", async () => {
    const calls = stubApi({ "GET /v1/skills?scope=team": [200, { skills: [SKILL] }] });
    renderTeam(<SkillsPage />);
    const link = await screen.findByRole("link", { name: "report-writer" });
    expect(link.getAttribute("href")).toBe("/admin/team/skills/s-1");
    expect(screen.getByRole("link", { name: "Open the Workbench" }).getAttribute("href")).toBe(
      "/me/skills?tab=workbench",
    );
    expect(screen.queryByRole("link", { name: "New skill" })).toBeNull();
    expect(summary(calls)).toContain("GET /v1/skills?scope=team");
  });

  it("shows a skill's access and reach without an editor", async () => {
    stubApi({
      "GET /v1/skills/s-1": [200, { skill: SKILL }],
      "GET /v1/skills/s-1/reach": [
        200,
        { offer_to_all: false, access: "available", approved: true, agents: [] },
      ],
      "GET /v1/skills/s-1/usage": [200, { uses: 0, last_used_at: null, agents: [] }],
      "GET /v1/skill-evals?scope=team&skill_id=s-1": [200, { evals: [] }],
    });
    renderTeam(<SkillAdminPage skillId="s-1" />);
    expect(await screen.findByRole("heading", { level: 1, name: "report-writer" })).toBeDefined();
    expect(screen.getByText(/Latest version: v0\.2\.0/)).toBeDefined();
    expect(screen.getByRole("link", { name: "All skills" }).getAttribute("href")).toBe(
      "/admin/team/skills",
    );
    expect(screen.queryByLabelText(/Instructions/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
  });
});

/** KOBE-996: Archive, Unarchive, Rename and Replace with the Catalog version (Workspace admins). */
describe("a team skill's lifecycle", () => {
  const ADMIN = { permissions: ["team.skills.review", "team.skills.installs.manage"] };
  const pageRoutes = (skill: Record<string, unknown> | readonly Record<string, unknown>[]) => ({
    "GET /v1/skills/s-1": Array.isArray(skill)
      ? skill.map((s) => [200, { skill: s }] as const)
      : [200, { skill }],
    "GET /v1/skills/s-1/reach": [
      200,
      { offer_to_all: false, access: "available", approved: true, agents: [] },
    ],
    "GET /v1/skills/s-1/usage": [200, { uses: 0, last_used_at: null, agents: [] }],
    "GET /v1/skill-evals?scope=team&skill_id=s-1": [200, { evals: [] }],
  });

  it("archives a skill and says which Default installed in its place", async () => {
    const archived = { ...SKILL, archived_at: "2026-12-13T10:00:00Z" };
    const calls = stubApi({
      ...pageRoutes([SKILL, archived]),
      "GET /v1/skills/s-1/catalog-copy": [
        200,
        { catalog_copy: null, freed_name_default: { name: "report-writer", semver: "1.1.0" } },
      ],
      "POST /v1/skills/s-1/archive": [
        200,
        { skill: archived, default_skill_installed: { name: "report-writer", semver: "1.1.0" } },
      ],
    } as never);
    renderTeam(<SkillAdminPage skillId="s-1" />, ADMIN);
    await userEvent.click(await screen.findByRole("button", { name: "Archive" }));
    const asked = await answerConfirm(/Archive report-writer/, "Archive");
    // Agents that name it get the Catalog skill instead: said before, not after (review M).
    expect(asked).toContain(
      "A Catalog skill named report-writer (1.1.0) will be installed in its place for agents that name report-writer.",
    );
    expect(
      await screen.findByText(
        /Archived\. The Default Catalog skill report-writer 1\.1\.0 is installed in its place\./,
      ),
    ).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Unarchive" })).toBeTruthy();
    expect(summary(calls)).toContain("POST /v1/skills/s-1/archive");
  });

  it("renames a skill and shows a refusal beside the form", async () => {
    const calls = stubApi({
      ...pageRoutes(SKILL),
      "GET /v1/skills/s-1/catalog-copy": [200, { catalog_copy: null }],
      "PUT /v1/skills/s-1/name": [
        409,
        { code: "name_taken", message: "Another of this Workspace's skills has that name." },
      ],
    } as never);
    renderTeam(<SkillAdminPage skillId="s-1" />, ADMIN);
    const field = await screen.findByLabelText("New name");
    await userEvent.clear(field);
    await userEvent.type(field, "report-writer-old");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    const refusal = await screen.findByText("Another of this Workspace's skills has that name.");
    expect(screen.getByRole("region", { name: "Archive or rename" }).contains(refusal)).toBe(true);
    const put = calls.find((c) => c.method === "PUT");
    expect(JSON.parse(String(put?.body))).toEqual({ name: "report-writer-old" });
  });

  it("offers to replace a promoted skill's team copy with the Catalog version", async () => {
    const calls = stubApi({
      ...pageRoutes(SKILL),
      "GET /v1/skills/s-1/catalog-copy": [
        200,
        { catalog_copy: { skill_id: "c-1", name: "report-writer", semver: "1.1.0" } },
      ],
      "POST /v1/skills/s-1/replace-with-catalog": [
        200,
        {
          skill: { ...SKILL, archived_at: "2026-12-13T10:00:00Z" },
          install: {
            skill_id: "c-1",
            name: "report-writer",
            semver: "1.1.0",
            pin_mode: "latest",
            access: "available",
          },
        },
      ],
    } as never);
    renderTeam(<SkillAdminPage skillId="s-1" />, ADMIN);
    expect(await screen.findByText(/is in the Site Catalog as report-writer 1\.1\.0/)).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Replace the team copy with the Catalog version" }),
    );
    await answerConfirm(/Replace report-writer/, "Replace");
    await waitFor(() =>
      expect(summary(calls)).toContain("POST /v1/skills/s-1/replace-with-catalog"),
    );
    expect(await screen.findByText(/Replaced: the Catalog's report-writer 1\.1\.0/)).toBeTruthy();
  });

  it("is not offered to Builders", async () => {
    stubApi(pageRoutes(SKILL) as never);
    renderTeam(<SkillAdminPage skillId="s-1" />, { role: "contributor", permissions: [] });
    await screen.findByRole("heading", { level: 1, name: "report-writer" });
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.queryByLabelText("New name")).toBeNull();
  });

  it("marks archived skills in the list", async () => {
    stubApi({
      "GET /v1/skills?scope=team": [
        200,
        { skills: [{ ...SKILL, archived_at: "2026-12-13T10:00:00Z" }] },
      ],
    } as never);
    renderTeam(<SkillsPage />);
    expect(await screen.findByText("Archived")).toBeTruthy();
  });

  it("asks before a rename that lets a Default Catalog skill take the old name", async () => {
    const calls = stubApi({
      ...pageRoutes(SKILL),
      "GET /v1/skills/s-1/catalog-copy": [
        200,
        { catalog_copy: null, freed_name_default: { name: "report-writer", semver: "1.1.0" } },
      ],
    } as never);
    renderTeam(<SkillAdminPage skillId="s-1" />, ADMIN);
    const field = await screen.findByLabelText("New name");
    await userEvent.clear(field);
    await userEvent.type(field, "report-writer-old");
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    const asked = await answerConfirm(/Rename report-writer/, "Cancel");
    expect(asked).toContain("for agents that name report-writer");
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });
});
