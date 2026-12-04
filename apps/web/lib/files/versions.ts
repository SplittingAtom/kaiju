/**
 * History of a workspace file (KOBE-877, html-iteration HI6): how a version is named in the list
 * and which of two chosen versions is the newer. Pure; the panel is
 * `components/files/file-history.tsx`.
 */
import type { FileVersionView } from "./api";

/** What made a version, in the member's words. */
export function versionOrigin(v: Pick<FileVersionView, "origin">): string {
  switch (v.origin) {
    case "member_save":
      return "You saved";
    case "proposal_commit":
      return "You committed the agent's proposal";
    case "restore":
      return "You restored an earlier version";
    case "before_review":
      return "Before review";
  }
}

/** "+120 bytes", "−3 bytes", "No size change", or "First version" (no version before it). */
export function sizeChangeText(change: number | null): string {
  if (change === null) return "First version";
  if (change === 0) return "No size change";
  const unit = Math.abs(change) === 1 ? "byte" : "bytes";
  return `${change > 0 ? "+" : "−"}${Math.abs(change).toLocaleString("en-US")} ${unit}`;
}

/** The two chosen versions as the Compare tabs show them: the newer is the New version. */
export function compareOrder(
  a: FileVersionView,
  b: FileVersionView,
): { readonly newer: FileVersionView; readonly older: FileVersionView } {
  return a.version >= b.version ? { newer: a, older: b } : { newer: b, older: a };
}

/** When a version was made, in the member's locale. */
export function versionTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
