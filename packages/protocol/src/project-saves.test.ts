import { describe, expect, it } from "vitest";
import { FOLDER_FILES_MAX, PROJECT_FILES_MAX, projectFilesMax } from "./projects.js";
import { PROJECT_SAVE_CHANGES_MAX, projectSaveRequestSchema } from "./project-saves.js";

const sha = "a".repeat(64);
const accepts = (change: object) =>
  projectSaveRequestSchema.safeParse({ changes: [change] }).success;

describe("direct saves (KOBE-1202)", () => {
  it("holds 1,000 files in a shared folder and 500 in a project or Repo", () => {
    expect([FOLDER_FILES_MAX, PROJECT_FILES_MAX]).toEqual([1000, 500]);
    expect((["folder", "project", "repo"] as const).map(projectFilesMax)).toEqual([1000, 500, 500]);
    expect(PROJECT_SAVE_CHANGES_MAX).toBe(FOLDER_FILES_MAX);
  });

  it("requires the version each change started from", () => {
    const content = { from: "workspace_file", path: "a.md" };
    expect(accepts({ op: "put", path: "a.md", base_sha256: null, content })).toBe(true);
    expect(accepts({ op: "put", path: "a.md", content })).toBe(false);
    expect(accepts({ op: "delete", path: "a.md", base_sha256: sha })).toBe(true);
    expect(accepts({ op: "delete", path: "a.md" })).toBe(false);
    expect(accepts({ op: "move", path: "a.md", to: "b.md", base_sha256: null })).toBe(false);
  });

  it("refuses paths that leave the folder, and empty saves", () => {
    expect(accepts({ op: "new_folder", path: "ok" })).toBe(true);
    for (const path of ["../x", "/x", "a//b", ""]) {
      expect(accepts({ op: "new_folder", path }), path).toBe(false);
    }
    expect(projectSaveRequestSchema.safeParse({ changes: [] }).success).toBe(false);
  });
});
