// @vitest-environment happy-dom
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { adminConnection, GIT_BASE, ID } from "./git-test-data";
import { SkillBackupSection } from "./team/skill-editor/skill-backup-section";
import { renderTeam, stubApi } from "./testing";

/** KOBE-1194: Workspace admins back the Workspace's own skills up to a repository they pick. */
const PATH = "/v1/team/skill-backup";
const backup = (over: Record<string, unknown> = {}) => ({
  backup: {
    connectionId: ID,
    connectionName: "acme on GitHub",
    repository: "acme/skills-backup",
    branch: "main",
    pushed: 3,
    pending: 0,
    failed: 0,
    lastPushedAt: "2027-01-01T10:00:00.000Z",
    error: null,
    nextAttemptAt: null,
    failures: [],
    ...over,
  },
});
const connections = (level: "read" | "read_write") => ({
  connections: [adminConnection({ access_level: level })],
  site: { enabled: true, allowed_hosts: [] },
  limit: 5,
  envelope_configured: true,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a Workspace's skill backup", () => {
  it("is started with a connection, a repository and a branch", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [
        [200, { backup: null }],
        [200, backup()],
      ],
      [`GET ${GIT_BASE}`]: [200, connections("read_write")],
      [`PUT ${PATH}`]: [200, backup()],
    });
    renderTeam(<SkillBackupSection />);
    await userEvent.type(await screen.findByLabelText(/^Repository/), "skills-backup");
    await userEvent.click(screen.getByRole("button", { name: "Start the backup" }));
    expect(await screen.findByText(/The first push starts now/)).toBeTruthy();
    expect(JSON.parse(String(calls.find((c) => c.method === "PUT")?.body))).toEqual({
      connectionId: ID,
      repository: "skills-backup",
      branch: "main",
    });
    expect((await screen.findByLabelText("Skill backup summary")).textContent).toMatch(/3 pushed/);
  });

  it("says why it can't push, lists what failed, and retries or turns off", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [
        200,
        backup({
          failed: 1,
          error: "The git host could not be reached.",
          nextAttemptAt: "2027-01-01T11:00:00.000Z",
          failures: [
            {
              skillId: "s-1",
              version: 2,
              name: "lake-query",
              semver: "1.1.0",
              attempts: 2,
              lastError: "the remote already has tag lake-query/v1.1.0 with other content",
              nextAttemptAt: null,
            },
          ],
        }),
      ],
      [`GET ${GIT_BASE}`]: [200, connections("read_write")],
      [`POST ${PATH}/retry`]: [200, backup()],
      [`DELETE ${PATH}`]: [204, null],
    });
    renderTeam(<SkillBackupSection />);
    expect(await screen.findByText(/The git host could not be reached/)).toBeTruthy();
    expect(screen.getByText("lake-query v1.1.0")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(await screen.findByText("Trying again now.")).toBeTruthy();
    await userEvent.click(await screen.findByRole("button", { name: "Turn off the backup" }));
    expect(await screen.findByText(/The backup is off/)).toBeTruthy();
    expect(calls.some((c) => c.method === "DELETE" && c.url === PATH)).toBe(true);
  });

  it("restores chosen skills as drafts and says what was refused (KOBE-1195)", async () => {
    const calls = stubApi({
      [`GET ${PATH}`]: [200, backup()],
      [`GET ${GIT_BASE}`]: [200, connections("read_write")],
      [`GET ${PATH}/skills`]: [
        200,
        {
          commit: "a".repeat(40),
          skills: [
            {
              name: "gone",
              description: "Does it.",
              semver: "1.1.0",
              exists: false,
              problem: null,
            },
            { name: "here", description: "Here.", semver: null, exists: true, problem: null },
            { name: "late", description: "Late.", semver: null, exists: false, problem: null },
          ],
        },
      ],
      [`POST ${PATH}/restore`]: [
        200,
        {
          skills: [
            { name: "gone", draftId: "d-1" },
            { name: "late", draftId: null, message: "The Workspace has a skill with that name." },
          ],
        },
      ],
    });
    renderTeam(<SkillBackupSection />);
    await userEvent.click(
      await screen.findByRole("button", { name: "Show the skills in the backup" }),
    );
    expect(
      ((await screen.findByRole("checkbox", { name: "here" })) as HTMLInputElement).disabled,
    ).toBe(true);
    await userEvent.click(screen.getByRole("checkbox", { name: "gone" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "late" }));
    await userEvent.click(screen.getByRole("button", { name: "Restore as drafts" }));
    const link = await screen.findByRole("link", { name: "open the draft" });
    expect(link.getAttribute("href")).toBe("/me/skills/drafts/d-1");
    expect(screen.getByText(/late was not restored: The Workspace has/)).toBeTruthy();
    const sent = calls.find((c) => c.url === `${PATH}/restore`);
    expect(JSON.parse(String(sent?.body))).toEqual({ names: ["gone", "late"] });
  });

  it("points to Git when no connection may write", async () => {
    stubApi({
      [`GET ${PATH}`]: [200, { backup: null }],
      [`GET ${GIT_BASE}`]: [200, connections("read")],
    });
    renderTeam(<SkillBackupSection />);
    expect(
      await screen.findByText(/needs a git connection with Read and write access/),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start the backup" })).toBeNull();
  });
});
