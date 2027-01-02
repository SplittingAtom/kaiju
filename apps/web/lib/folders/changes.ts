/**
 * What is new or updated in a shared folder since the member last opened it (KOBE-1207, Shared
 * Folders UI8), as the rail and the folder's page say it: in words, so never by colour alone.
 */
import type { FolderChangeCounts, FolderFileMark } from "@kaiju/protocol";

/** Marked files by their path inside the folder. */
export type FolderMarks = ReadonlyMap<string, FolderFileMark>;

export const MARK_LABELS: Record<FolderFileMark, string> = { new: "New", updated: "Updated" };

/** The marks of the files below `inside` (a folder in the shared folder). */
export function countMarks(marks: FolderMarks, inside: string): FolderChangeCounts {
  const counts = { new: 0, updated: 0 };
  for (const [path, mark] of marks) if (path.startsWith(`${inside}/`)) counts[mark] += 1;
  return counts;
}

const files = (n: number, word: string) => `${n} ${word} ${n === 1 ? "file" : "files"}`;

/** "2 new files, 1 updated file": hover text and screen readers; undefined when nothing is marked. */
export function changesInWords(counts: FolderChangeCounts | undefined): string | undefined {
  if (counts === undefined) return undefined;
  const parts = [
    ...(counts.new > 0 ? [files(counts.new, "new")] : []),
    ...(counts.updated > 0 ? [files(counts.updated, "updated")] : []),
  ];
  return parts.length === 0 ? undefined : parts.join(", ");
}

/** The same for a narrow row: "2 new", "1 updated", "3 changed". */
export function changesInShort({ new: added, updated }: FolderChangeCounts): string {
  if (updated === 0) return `${added} new`;
  return added === 0 ? `${updated} updated` : `${added + updated} changed`;
}
