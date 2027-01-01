// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import type { SkillRepoView } from "@kaiju/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerConfirm, renderSite, stubApi } from "../testing";
import { SkillReposPage } from "./skill-repos-page";

/** KOBE-1191: a topic tag's repository on the Skills Repos page. */
const BASE = "/v1/site/skill-repos";
const COMMIT = "c".repeat(40);
const repo = (over: Partial<SkillRepoView> = {}): SkillRepoView => ({
  id: "r-fin",
  kind: "topic",
  tag: { id: "t-fin", name: "finance" },
  direction: "get",
  active: false,
  url: "https://git.example.com/finance.git",
  branch: "main",
  folder: "skills",
  enabled: true,
  token: null,
  host: { name: "git.example.com", inCeiling: true },
  checking: false,
  lastCheckedAt: "2026-12-31T10:00:00.000Z",
  commit: COMMIT,
  error: null,
  skills: [],
  ...over,
});
const list = (...repos: SkillRepoView[]) => ({ available: true, repos });
const bodyOf = (calls: ReturnType<typeof stubApi>, method: string) =>
  JSON.parse(String(calls.find((c) => c.method === method)?.body)) as unknown;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("topic tag repositories (KOBE-1191)", () => {
  it("adds one to a topic tag that has none", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, list()],
        [200, list(repo({ checking: true, commit: null, lastCheckedAt: null }))],
      ],
      "GET /v1/site/skills/tags": [
        200,
        {
          tags: [
            { id: "t-def", name: "default", kind: "system", status: "active" },
            { id: "t-old", name: "legacy", kind: "topic", status: "retired" },
            { id: "t-fin", name: "finance", kind: "topic", status: "active" },
          ],
        },
      ],
      [`POST ${BASE}`]: [201, { repo: repo({ checking: true }) }],
    });
    renderSite(<SkillReposPage />);
    await userEvent.click(await screen.findByRole("button", { name: "Add a repository" }));
    const form = within(
      await screen.findByRole("form", { name: "Add a repository to a topic tag" }),
    );
    expect(form.getAllByRole("option").map((o) => o.textContent)).toEqual(["finance"]);
    await userEvent.type(form.getByLabelText(/^Address/), "https://git.example.com/finance.git");
    await userEvent.click(form.getByRole("button", { name: "Add and read it" }));
    expect(await screen.findByText(/the tag changes only when you confirm/)).toBeTruthy();
    expect(bodyOf(calls, "POST")).toEqual({
      tagId: "t-fin",
      direction: "get",
      url: "https://git.example.com/finance.git",
      branch: "main",
      folder: "skills",
    });
  });

  it("lists the skills that lose the tag and confirms exactly those (ac-2)", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, list(repo())],
        [200, list(repo({ active: true }))],
      ],
      [`GET ${BASE}/r-fin/tag-changes`]: [
        200,
        {
          commit: COMMIT,
          keep: [{ id: "s-1", name: "ours" }],
          gain: [],
          lose: [{ id: "s-2", name: "theirs" }],
        },
      ],
      [`POST ${BASE}/r-fin/activate`]: [200, { repo: repo({ active: true }) }],
    });
    const { container } = renderSite(<SkillReposPage />);
    expect(await screen.findByText(/still set by hand/)).toBeTruthy();
    expect(await screen.findByText(/Lose the tag, and stay in the Catalog \(1\)/)).toBeTruthy();
    const found = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(found.violations.map((v) => v.id)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Let the repository decide…" }));
    expect(await screen.findByText(/1 skill will lose the tag: theirs/)).toBeTruthy();
    await answerConfirm(/Let the repository decide finance/, "Let the repository decide");
    expect(await screen.findByText("The repository decides the tag")).toBeTruthy();
    expect(bodyOf(calls, "POST")).toEqual({ commit: COMMIT, lose: ["s-2"] });
  });

  it("removes the address after saying that the skills keep the tag (ac-3)", async () => {
    const calls = stubApi({
      [`GET ${BASE}`]: [
        [200, list(repo({ active: true }))],
        [200, list()],
      ],
      [`DELETE ${BASE}/r-fin`]: [204],
    });
    renderSite(<SkillReposPage />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Remove the repository of finance" }),
    );
    expect(await screen.findByText(/The skills that have finance keep it/)).toBeTruthy();
    await answerConfirm(/Remove the repository of finance/, "Remove");
    expect(await screen.findByText(/The tag is set by hand again/)).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE")).toBe(true);
  });

  it("marks a skill that is gone and offers no Update for a topic tag (1191 ac-4)", async () => {
    const entry = {
      problem: null,
      semver: "1.1.0",
      installedSemver: "1.0.0",
      editedHere: false,
      catalogSkillId: "s-1",
      summary: null,
      changelog: null,
      verdict: "pass" as const,
      packageHash: "a".repeat(64),
    };
    stubApi({
      [`GET ${BASE}`]: [
        200,
        list(
          repo({
            active: true,
            skills: [
              { ...entry, id: "e-1", name: "ours", state: "gone" },
              { ...entry, id: "e-2", name: "fresh", state: "newer" },
            ],
          }),
        ),
      ],
    });
    renderSite(<SkillReposPage />);
    expect(await screen.findByText("No longer in the repo")).toBeTruthy();
    expect(screen.getByText(/It lost the tag\. Your version keeps working/)).toBeTruthy();
    const table = within(screen.getByRole("table"));
    expect(table.getAllByRole("button").map((b) => b.textContent)).toEqual(["Review fresh"]);
    await userEvent.click(screen.getByRole("button", { name: "Settings of finance" }));
    await userEvent.type(screen.getByLabelText(/^Folder/), "/more");
    expect(screen.getByText(/set by hand until you confirm/)).toBeTruthy();
  });

  describe("approval (KOBE-1192)", () => {
    const HASH = "a".repeat(64);
    const fresh = {
      id: "e-2",
      name: "fresh",
      state: "new" as const,
      problem: null,
      semver: "1.0.0",
      installedSemver: null,
      editedHere: false,
      catalogSkillId: null,
      summary: null,
      changelog: null,
      verdict: "caution" as const,
      packageHash: HASH,
    };
    const routes = (over: Partial<SkillRepoView> = {}) => ({
      [`GET ${BASE}`]: [200, list(repo({ active: true, skills: [fresh], ...over }))] as const,
      [`GET ${BASE}/r-fin/skills/e-2/diff`]: [
        200,
        {
          against: null,
          commit: COMMIT,
          findings: [
            { severity: "caution", category: "network", rule: "net-1", file: "run.py", line: 3 },
          ],
          files: [],
          changedFiles: 0,
          truncated: false,
        },
      ] as const,
    });

    it("shows the commit and the scan, then approves exactly that", async () => {
      const calls = stubApi({
        ...routes(),
        [`POST ${BASE}/r-fin/skills/e-2/approve`]: [200, { skillId: "s-9", repo: repo() }],
      });
      renderSite(<SkillReposPage />);
      expect(await screen.findByText("New, waiting for approval")).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Review fresh" }));
      expect(await screen.findByText(/network \(net-1\) in run\.py, line 3/)).toBeTruthy();
      expect(screen.getByText(/From commit/)).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Approve fresh" }));
      expect(await screen.findByText(/No Workspace gets it until it installs it/)).toBeTruthy();
      await answerConfirm(/Approve fresh 1\.0\.0/, "Approve");
      expect(await screen.findByText("Approved fresh 1.0.0.")).toBeTruthy();
      expect(bodyOf(calls, "POST")).toEqual({ commit: COMMIT, packageHash: HASH });
    });

    it("rejects, and says what a refusal was about", async () => {
      stubApi({
        ...routes(),
        [`POST ${BASE}/r-fin/skills/e-2/reject`]: [
          409,
          { code: "changed", message: "The repository changed since you looked." },
        ],
      });
      renderSite(<SkillReposPage />);
      await userEvent.click(await screen.findByRole("button", { name: "Review fresh" }));
      await userEvent.click(await screen.findByRole("button", { name: "Reject fresh" }));
      await answerConfirm(/Reject fresh 1\.0\.0/, "Reject");
      expect(await screen.findByText(/The repository changed since you looked/)).toBeTruthy();
    });

    it("offers no review before the repository decides the tag", async () => {
      stubApi({
        ...routes({ active: false, commit: null }),
      });
      renderSite(<SkillReposPage />);
      expect(await screen.findByText("New, waiting for approval")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Review fresh" })).toBeNull();
    });
  });
});
