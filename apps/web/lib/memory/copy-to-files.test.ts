import { describe, expect, it, vi } from "vitest";
import type { FilesApi, FileEntry } from "../files/api";
import { copyNoteToFiles, noteCopyPath, replaceNoteCopy } from "./copy-to-files";

/** KOBE-1056 (MN-6): Copy to My files names the file after the note and never overwrites unasked. */
const entry = (path: string, sha256 = "abc"): FileEntry => ({
  name: path.split("/").at(-1) ?? path,
  path,
  type: "file",
  sizeBytes: 3,
  mtime: "2026-12-24T00:00:00Z",
  source: "synced",
  area: "workspace",
  sha256,
});

function api(over: Partial<FilesApi> = {}): FilesApi {
  return {
    save: vi.fn((path: string) => Promise.resolve({ ok: true, status: 200, data: entry(path) })),
    list: vi.fn(() =>
      Promise.resolve({ ok: true, status: 200, data: { path: "", entries: [entry("tools.md")] } }),
    ),
    ...over,
  } as unknown as FilesApi;
}

const conflict = {
  ok: false as const,
  error: { status: 409, code: "version_conflict", message: "changed" },
};

describe("noteCopyPath", () => {
  it("is the note's file name at the top of My files", () => {
    expect(noteCopyPath("MEMORY.md")).toBe("MEMORY.md");
    expect(noteCopyPath("topics/trips/markets.md")).toBe("markets.md");
  });

  it("falls back to note.md for a name My files would refuse", () => {
    expect(noteCopyPath("topics/a$b.md")).toBe("note.md");
    expect(noteCopyPath("topics/")).toBe("note.md");
  });
});

describe("copyNoteToFiles", () => {
  it("creates the file without a base version (never over one)", async () => {
    const files = api();
    const out = await copyNoteToFiles(files, "topics/tools.md", "# Tools\n");
    expect(out).toEqual({ kind: "copied", path: "tools.md", entry: entry("tools.md") });
    expect(files.save).toHaveBeenCalledWith("tools.md", "", "# Tools\n");
  });

  it("asks when a file of that name is there", async () => {
    const files = api({ save: vi.fn(() => Promise.resolve(conflict)) as never });
    expect(await copyNoteToFiles(files, "tools.md", "x")).toEqual({
      kind: "exists",
      path: "tools.md",
    });
  });

  it("passes other errors on, described", async () => {
    const error = { status: 403, code: "read_only", message: "no" };
    const files = api({ save: vi.fn(() => Promise.resolve({ ok: false, error })) as never });
    expect(await copyNoteToFiles(files, "tools.md", "x")).toMatchObject({
      kind: "error",
      error: { code: "read_only" },
    });
  });
});

describe("replaceNoteCopy", () => {
  it("saves over exactly the version the listing shows", async () => {
    const files = api();
    expect(await replaceNoteCopy(files, "tools.md", "new")).toMatchObject({
      kind: "copied",
      path: "tools.md",
    });
    expect(files.save).toHaveBeenCalledWith("tools.md", "abc", "new");
  });

  it("refuses again when the file changed in between", async () => {
    const files = api({ save: vi.fn(() => Promise.resolve(conflict)) as never });
    expect(await replaceNoteCopy(files, "tools.md", "new")).toEqual({
      kind: "exists",
      path: "tools.md",
      changedAgain: true,
    });
  });
});
