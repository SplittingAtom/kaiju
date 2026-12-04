import { describe, expect, it } from "vitest";
import type { FileEntry } from "../../lib/files/api";
import { rowBindings } from "./file-row-menus";

/** KOBE-877: History in a file's ⋯ menu, for text files the member may write only. */
const entry = (path: string, type: "file" | "dir" = "file"): FileEntry => ({
  name: path.split("/").at(-1) ?? path,
  path,
  type,
  sizeBytes: 1,
  mtime: "2026-12-04T00:00:00.000Z",
  source: "synced",
  area: path.startsWith("projects/") ? "projects" : "workspace",
});

const noop = () => {};
const handlers = {
  onOpen: noop,
  onMention: noop,
  onDownload: noop,
  onRename: noop,
  onMove: noop,
  onCopyPath: noop,
  onDelete: noop,
  onPromote: undefined,
  onHistory: noop,
};

describe("History in a file's ⋯ menu (KOBE-877)", () => {
  it("is offered for the member's own text files", () => {
    for (const path of ["notes.md", "site/index.html", "a.py"]) {
      expect(rowBindings(entry(path), undefined, handlers), path).toHaveProperty("file-history");
    }
  });

  it("is not offered for folders, binary files, read-only areas or without a handler", () => {
    expect(rowBindings(entry("docs", "dir"), undefined, handlers)).not.toHaveProperty(
      "file-history",
    );
    expect(rowBindings(entry("photo.png"), undefined, handlers)).not.toHaveProperty("file-history");
    expect(rowBindings(entry("projects/p/a.md"), undefined, handlers)).not.toHaveProperty(
      "file-history",
    );
    expect(rowBindings(entry("projects/p/a.md"), new Set(["p"]), handlers)).toHaveProperty(
      "file-history",
    );
    expect(
      rowBindings(entry("notes.md"), undefined, { ...handlers, onHistory: undefined }),
    ).not.toHaveProperty("file-history");
  });
});
