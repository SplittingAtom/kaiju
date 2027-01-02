import { describe, expect, it } from "vitest";
import type { ArtifactSummaryView } from "./artifacts";
import type { FileEntry } from "../files/api";
import { conversationFiles, folderLabel, stackLabel } from "./conversation-files";

const artifact = (id: string, updatedAt: string, title = id): ArtifactSummaryView => ({
  id,
  threadId: "t",
  kind: "markdown",
  title,
  language: null,
  currentVersion: 1,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt,
});
const file = (path: string, mtime: string): FileEntry => ({
  name: path.slice(path.lastIndexOf("/") + 1),
  path,
  type: "file",
  sizeBytes: 1,
  mtime,
  source: "synced",
  area: "workspace",
});

describe("a conversation's files and artifacts as one list (KOBE-1225)", () => {
  it("is newest first, artifacts and files together; of equal times the later listed first", () => {
    const list = conversationFiles(
      [artifact("a1", "2026-10-02T00:00:00Z")],
      [
        file("old.md", "2026-10-01T00:00:00Z"),
        file("same-1.md", "2026-10-03T00:00:00Z"),
        file("same-2.md", "2026-10-03T00:00:00.000Z"),
        file("no-time.md", ""),
      ],
    );
    expect(list.map((i) => i.name)).toEqual([
      "same-2.md",
      "same-1.md",
      "a1",
      "old.md",
      "no-time.md",
    ]);
  });

  it("names the folder each file is in, a shared one without the projects/ mount", () => {
    expect(folderLabel("notes.md")).toBe("My files");
    expect(folderLabel("reports/q3/notes.md")).toBe("My files / reports / q3");
    expect(folderLabel("projects/research/overview.md")).toBe("research");
    expect(folderLabel("projects/research/topic-a/overview.md")).toBe("research / topic-a");
    // A file directly in projects/ is in no shared folder.
    expect(folderLabel("projects/loose.md")).toBe("My files / projects");
  });

  it("names the count by what it counts", () => {
    const a = [artifact("a", ""), artifact("b", "")];
    const f = [file("x", ""), file("y", "")];
    expect(stackLabel(conversationFiles([], f))).toBe("2 files");
    expect(stackLabel(conversationFiles(a, []))).toBe("2 artifacts");
    expect(stackLabel(conversationFiles(a, f))).toBe("4 files and artifacts");
  });
});
