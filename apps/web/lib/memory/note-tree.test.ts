import { describe, expect, it } from "vitest";
import { noteTree, type NoteNode } from "./note-tree";

/** KOBE-1053 (MN-1): the Files panel's Memory folders come from the note paths. */
const doc = (id: string, path: string) => ({ id, path });

const names = (nodes: readonly NoteNode<{ id: string; path: string }>[]): unknown[] =>
  nodes.map((n) => (n.kind === "folder" ? { [n.name]: names(n.children) } : n.name));

describe("noteTree", () => {
  it("nests notes in folders from their paths, folders first, MEMORY.md first of the files", () => {
    const tree = noteTree([
      doc("1", "topics/trips/2026-12-markets.md"),
      doc("2", "zeta.md"),
      doc("3", "MEMORY.md"),
      doc("4", "topics/food.md"),
      doc("5", "alpha.md"),
      doc("6", "topics/trips/MEMORY.md"),
    ]);
    expect(names(tree)).toEqual([
      { topics: [{ trips: ["MEMORY.md", "2026-12-markets.md"] }, "food.md"] },
      "MEMORY.md",
      "alpha.md",
      "zeta.md",
    ]);
  });

  it("gives folders their full path and notes their doc", () => {
    const [folder] = noteTree([doc("1", "a/b.md")]);
    expect(folder).toMatchObject({ kind: "folder", path: "a" });
    if (folder?.kind !== "folder") throw new Error("folder expected");
    expect(folder.children[0]).toMatchObject({ kind: "note", path: "a/b.md", doc: { id: "1" } });
  });

  it("is empty for no notes", () => {
    expect(noteTree([])).toEqual([]);
  });
});
