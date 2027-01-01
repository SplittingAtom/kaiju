// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import {
  SITE_SKILLS_REPO_URL,
  type SkillRepoEntryView,
  type SkillRepoList,
  type SkillRepoView,
} from "@kaiju/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canSee, findSection } from "../../../lib/admin/nav/registry";
import { answerConfirm, renderSite, stubApi } from "../testing";
import { SkillReposPage } from "./skill-repos-page";

/** KOBE-1190: the Skills Repos page. */
const BASE = "/v1/site/skill-repos";
const hash = (c: string) => c.repeat(64);
const skill = (name: string, over: Partial<SkillRepoEntryView> = {}): SkillRepoEntryView => ({
  id: `e-${name}`,
  name,
  state: "newer",
  problem: null,
  semver: "1.1.0",
  installedSemver: "1.0.0",
  editedHere: false,
  catalogSkillId: `s-${name}`,
  summary: `Does ${name}.`,
  changelog: null,
  verdict: "pass",
  packageHash: hash("a"),
  ...over,
});
const repo = (over: Partial<SkillRepoView> = {}): SkillRepoView => ({
  id: "r-1",
  kind: "site",
  tag: null,
  direction: null,
  active: false,
  url: SITE_SKILLS_REPO_URL,
  branch: "main",
  folder: "skills",
  enabled: true,
  token: null,
  host: { name: "github.com", inCeiling: true },
  checking: false,
  lastCheckedAt: "2026-12-31T10:00:00.000Z",
  commit: "c".repeat(40),
  error: null,
  skills: [],
  backup: null,
  ...over,
});
const list = (over: Partial<SkillRepoView> = {}): SkillRepoList => ({
  available: true,
  repos: [repo(over)],
});
const row = (name: string) =>
  within(screen.getByRole("rowheader", { name: new RegExp(`^${name}`) }).closest("tr") as never);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Skills Repos page (KOBE-1190)", () => {
  it("shows what is newer, compares the files and updates one skill (ac-1)", async () => {
    const plans = skill("plans", { changelog: "Better plans." });
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, list({ skills: [plans, skill("notes", { state: "unchanged", semver: "1.0.0" })] })],
        [200, list({ skills: [{ ...plans, state: "unchanged", installedSemver: "1.1.0" }] })],
      ],
      [`GET ${BASE}/r-1/skills/e-plans/diff`]: [
        200,
        {
          against: { id: "v-1", semver: "1.0.0" },
          files: [
            {
              path: "SKILL.md",
              status: "changed",
              size: 10,
              binary: false,
              hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }],
            },
          ],
          changedFiles: 1,
          truncated: false,
        },
      ],
      [`GET ${BASE}/r-1/skills/e-plans/file?path=SKILL.md`]: [
        200,
        {
          path: "SKILL.md",
          size: 1,
          sha256: hash("d"),
          encoding: "text",
          text: "whole text",
          truncated: false,
        },
      ],
      [`POST ${BASE}/r-1/update`]: [
        200,
        {
          results: [
            { id: "e-plans", name: "plans", semver: "1.1.0", outcome: "updated", message: "" },
          ],
        },
      ],
    });
    const { container } = renderSite(<SkillReposPage />);
    expect(await screen.findByText("Better plans.")).toBeTruthy();
    expect(row("plans").getByText("Update available")).toBeTruthy();
    expect(row("notes").getByText("Up to date")).toBeTruthy();
    expect(row("notes").queryByRole("button")).toBeNull();

    await userEvent.click(row("plans").getByRole("button", { name: "Compare of plans" }));
    const changes = await screen.findByRole("region", { name: "Changes in plans 1.1.0" });
    expect(within(changes).getByText(/Against the approved version 1\.0\.0/)).toBeTruthy();
    await userEvent.click(within(changes).getByRole("button", { name: "View SKILL.md" }));
    expect(await within(changes).findByText("whole text")).toBeTruthy();
    const found = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(found.violations.map((v) => v.id)).toEqual([]);

    await userEvent.click(within(changes).getByRole("button", { name: "Update plans" }));
    await answerConfirm(/Update plans to 1\.1\.0/, "Update");
    expect(await screen.findByText("Updated: plans.")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(JSON.parse(String(post?.body))).toEqual({
      skills: [{ id: "e-plans", packageHash: hash("a") }],
    });
  });

  it("updates all that can be, and says why one was not (ac-1)", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [
        200,
        list({
          skills: [
            skill("plans"),
            skill("fresh", { state: "new", installedSemver: null, packageHash: hash("b") }),
            skill("mine", { editedHere: true }),
          ],
        }),
      ],
      [`POST ${BASE}/r-1/update`]: [
        200,
        {
          results: [
            { id: "e-plans", name: "plans", semver: "1.1.0", outcome: "updated", message: "" },
            {
              id: "e-fresh",
              name: null,
              semver: null,
              outcome: "changed",
              message: "The repository changed since you looked.",
            },
          ],
        },
      ],
    });
    renderSite(<SkillReposPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Update all (2)" }));
    await answerConfirm(/Update 2 skills/, "Update all");
    expect(await screen.findByText("fresh: The repository changed since you looked.")).toBeTruthy();
    expect(screen.getByText("Updated: plans.")).toBeTruthy();
    const post = calls.find((c) => c.method === "POST");
    expect(
      (JSON.parse(String(post?.body)) as { skills: { id: string }[] }).skills.map((s) => s.id),
    ).toEqual(["e-plans", "e-fresh"]);
    // A skill edited here is never in it; its own page compares and resets.
    expect(row("mine").getByRole("link").getAttribute("href")).toBe(
      "/admin/site/skill-tags/catalog/s-mine",
    );
    expect(row("mine").queryByRole("button")).toBeNull();
  });

  it("says what to do about held back skills, conflicts and a new major (ac-2)", async () => {
    stubApi({
      [`GET ${BASE}`]: [
        200,
        list({
          skills: [
            skill("major", { semver: "2.0.0" }),
            skill("future", {
              state: "held_back",
              problem: { code: "needs_skill_level", message: "It needs skill level 9." },
            }),
            skill("taken", {
              state: "conflicting",
              problem: { code: "name_taken", message: "Another skill is named taken." },
            }),
            skill("left", { state: "gone", semver: null, packageHash: null }),
          ],
        }),
      ],
    });
    renderSite(<SkillReposPage />);
    expect(await screen.findByText(/It needs skill level 9\. Upgrade Kaiju/)).toBeTruthy();
    expect(
      row("taken").getByText(/Another skill is named taken\. Nothing you must do/),
    ).toBeTruthy();
    expect(row("major").getByText(/Move Default to major 2/)).toBeTruthy();
    expect(row("left").getByText("No longer in the repo")).toBeTruthy();
    for (const name of ["future", "taken", "left"])
      expect(row(name).queryByRole("button")).toBeNull();
  });

  it("offers to allow the host, then checks (ac-2)", async () => {
    const host = { name: "github.com", inCeiling: false };
    const error = { code: "host_not_allowed" as const, message: "github.com is not in …" };
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, list({ host, error, commit: null })],
        [200, list({ skills: [skill("plans")] })],
      ],
      "POST /v1/site/egress-ceiling": [200, { domain: { domain: "github.com" } }],
      [`POST ${BASE}/r-1/check`]: [202, { repo: repo({ checking: true }) }],
    });
    renderSite(<SkillReposPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Allow github.com and check" }),
    );
    expect(await screen.findByText("Update available")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual([
      "/v1/site/egress-ceiling",
      `${BASE}/r-1/check`,
    ]);
  });

  it("shows a failed check with the next step and keeps the last list (ac-2)", async () => {
    stubApi({
      [`GET ${BASE}`]: [
        200,
        list({
          error: { code: "sign_in_refused", message: "The host refused the sign-in." },
          skills: [skill("plans")],
        }),
      ],
    });
    renderSite(<SkillReposPage />);
    expect(await screen.findByText(/The host refused the sign-in\./)).toBeTruthy();
    expect(screen.getByText(/enter a token that may read it/)).toBeTruthy();
    expect(screen.getByText(/from the last check that worked/)).toBeTruthy();
  });

  it("is in the Site console for Site admins only (ac-3)", () => {
    const section = findSection("site", "skill-repos");
    const user = { id: "u-1", name: "Ada", email: "ada@example.com" };
    const sees = (siteRole: "owner" | "admin" | "user") =>
      section && canSee(section, { console: "site", user, siteRole });
    expect([sees("owner"), sees("admin"), sees("user")]).toEqual([true, true, false]);
  });

  it("changes the address, warns that the token goes, and sends only what changed", async () => {
    const stored = { token: { username: "x-access-token", hint: "…n-42" } };
    const calls = stubApi({
      [`GET ${BASE}`]: [200, list(stored)],
      [`PATCH ${BASE}/r-1`]: [200, { repo: repo() }],
    });
    renderSite(<SkillReposPage />);
    const save = await screen.findByRole("button", { name: "Save" });
    expect(save.hasAttribute("disabled")).toBe(true);
    const address = screen.getByLabelText(/^Address/);
    await userEvent.clear(address);
    await userEvent.type(address, "https://git.example.com/skills.git");
    expect(screen.getByText(/removes the stored token/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText("Token"), "secret-token");
    expect(screen.queryByText(/removes the stored token/)).toBeNull();
    await userEvent.click(save);
    expect(await screen.findByText("Skills Repo settings saved.")).toBeTruthy();
    const patch = calls.find((c) => c.method === "PATCH");
    expect(JSON.parse(String(patch?.body))).toEqual({
      url: "https://git.example.com/skills.git",
      token: "secret-token",
    });
  });
});
