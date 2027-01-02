import { describe, expect, it } from "vitest";
import {
  copiedProjectMessage,
  copyProjectRequestSchema,
  promotedFolderMessage,
  promoteFolderRequestSchema,
  SHARED_FOLDER_MESSAGE,
} from "./index.js";

/** KOBE-586 (PF3): the promote request is strict, name only beside the path (no visibility). */
describe("promoteFolderRequestSchema", () => {
  /** What the preview told the member (KOBE-1206). */
  const files_sha256 = "f".repeat(64);

  it("takes a workspace path, a project name and what the preview told", () => {
    const body = { path: "docs/q3", name: "Q3" };
    expect(promoteFolderRequestSchema.safeParse({ ...body, files_sha256 }).success).toBe(true);
    expect(promoteFolderRequestSchema.safeParse(body).success).toBe(false);
  });

  it("refuses unknown keys, the retired visibility among them", () => {
    for (const body of [
      { path: "docs", name: "Docs", visibility: "workspace" },
      { path: "docs", name: "Docs", slug: "docs" },
    ]) {
      expect(promoteFolderRequestSchema.safeParse({ ...body, files_sha256 }).success).toBe(false);
    }
  });

  it("takes the folder kind and no other (KOBE-1205)", () => {
    const body = { path: "docs", name: "Docs", files_sha256 };
    expect(promoteFolderRequestSchema.safeParse({ ...body, kind: "folder" }).success).toBe(true);
    for (const kind of ["project", "repo", "", null]) {
      expect(promoteFolderRequestSchema.safeParse({ ...body, kind }).success).toBe(false);
    }
    // The folders above a shared one stay private: its history never names them.
    expect(SHARED_FOLDER_MESSAGE).toBe("Shared from My files");
  });

  it("refuses bad paths and names", () => {
    for (const body of [
      { path: "", name: "Docs" },
      { path: "../etc", name: "Docs" },
      { path: "/abs", name: "Docs" },
      { path: "docs", name: "   " },
      { path: "docs", name: "x".repeat(101) },
      { path: "docs" },
    ]) {
      const res = promoteFolderRequestSchema.safeParse({ ...body, files_sha256 });
      expect(res.success, JSON.stringify(body)).toBe(false);
    }
  });

  it("words the first commit after the folder", () => {
    expect(promotedFolderMessage("docs/q3")).toBe("Imported from My files/docs/q3");
  });
});

/** KOBE-1205 (SF6): a project's files copied to a new shared folder. */
describe("copyProjectRequestSchema", () => {
  it("takes a name only", () => {
    expect(copyProjectRequestSchema.parse({ name: " Plans " })).toEqual({ name: "Plans" });
    for (const body of [
      {},
      { name: " " },
      { name: "x".repeat(101) },
      { name: "A", kind: "folder" },
    ]) {
      expect(copyProjectRequestSchema.safeParse(body).success).toBe(false);
    }
    expect(copiedProjectMessage("Plans", 4)).toBe("Copied from Plans, version 4");
  });
});
