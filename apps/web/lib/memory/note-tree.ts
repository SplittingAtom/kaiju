/**
 * The Files panel's Memory folders (KOBE-1053, MN-1): notes have no folders of their own, so the
 * folders come from the segments of their paths (1-4, `memoryPathSchema`). Folders sort first,
 * then the notes, the index (`MEMORY.md`) first of them; otherwise by name. Pure.
 */
export const NOTE_INDEX_FILE = "MEMORY.md";

export type NoteNode<D extends { readonly path: string }> =
  | {
      readonly kind: "folder";
      readonly name: string;
      readonly path: string;
      readonly children: readonly NoteNode<D>[];
    }
  | { readonly kind: "note"; readonly name: string; readonly path: string; readonly doc: D };

interface Draft<D> {
  readonly folders: Map<string, Draft<D>>;
  readonly notes: { readonly name: string; readonly doc: D }[];
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const noteOrder = (a: string, b: string) =>
  a === NOTE_INDEX_FILE ? -1 : b === NOTE_INDEX_FILE ? 1 : byName(a, b);

function build<D extends { readonly path: string }>(
  draft: Draft<D>,
  prefix: string,
): NoteNode<D>[] {
  const folders = [...draft.folders.entries()]
    .sort(([a], [b]) => byName(a, b))
    .map(([name, inner]): NoteNode<D> => {
      const path = `${prefix}${name}`;
      return { kind: "folder", name, path, children: build(inner, `${path}/`) };
    });
  const notes = [...draft.notes]
    .sort((a, b) => noteOrder(a.name, b.name))
    .map((n): NoteNode<D> => ({ kind: "note", name: n.name, path: n.doc.path, doc: n.doc }));
  return [...folders, ...notes];
}

export function noteTree<D extends { readonly path: string }>(
  docs: readonly D[],
): readonly NoteNode<D>[] {
  const root: Draft<D> = { folders: new Map(), notes: [] };
  for (const doc of docs) {
    const parts = doc.path.split("/");
    const name = parts.pop() ?? doc.path;
    let at = root;
    for (const part of parts) {
      let next = at.folders.get(part);
      if (!next) {
        next = { folders: new Map(), notes: [] };
        at.folders.set(part, next);
      }
      at = next;
    }
    at.notes.push({ name, doc });
  }
  return build(root, "");
}
