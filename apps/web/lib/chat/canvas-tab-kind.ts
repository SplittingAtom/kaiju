/**
 * The canvas's tab cards (KOBE-1132): what kind of item a tab shows (CT-3, its icon), how much
 * neighbouring cards overlap (CT-2), how many are scrolled out of view (the "… N more" menu) and
 * which tabs "Close to the right" closes (CT-6). Pure, so the strip's rules are tested apart from
 * layout.
 */
import type { ArtifactKind } from "./artifacts";
import { isAppTab } from "../apps/app-tabs";
import { agentIdOfTab } from "../agents/agent-tabs";
import { filePathOfTab, previewOf } from "../files/preview";
import { noteIdOfTab } from "../memory/note-tabs";
import { draftIdOfTab } from "../skills/skill-tabs";

export type CanvasTabKind =
  | "file"
  | "code"
  | "markdown"
  | "table"
  | "pdf"
  | "image"
  | "html"
  | "diagram"
  | "note"
  | "skill"
  | "agent"
  | "app"
  | "artifact";

const FILE_KINDS: Readonly<Record<string, CanvasTabKind>> = {
  markdown: "markdown",
  csv: "table",
  tsv: "table",
  json: "code",
  code: "code",
  text: "file",
  html: "html",
  pdf: "pdf",
  image: "image",
  svg: "image",
  none: "file",
};

const ARTIFACT_KINDS: Readonly<Record<ArtifactKind, CanvasTabKind>> = {
  html: "html",
  svg: "image",
  markdown: "markdown",
  mermaid: "diagram",
  code: "code",
  csv: "table",
};

/** The kind of a tab, from its id (and an artifact's kind when the thread's list has it). */
export function canvasTabKind(id: string, artifactKind?: ArtifactKind | null): CanvasTabKind {
  const path = filePathOfTab(id);
  if (path !== null) return FILE_KINDS[previewOf(path).kind] ?? "file";
  if (draftIdOfTab(id) !== null) return "skill";
  if (agentIdOfTab(id) !== null) return "agent";
  if (noteIdOfTab(id) !== null) return "note";
  if (isAppTab(id)) return "app";
  return artifactKind ? ARTIFACT_KINDS[artifactKind] : "artifact";
}

/** The most two neighbouring cards overlap (px), reached at {@link TIGHTEST_AT} tabs. */
export const MAX_OVERLAP_PX = 14;
const MIN_OVERLAP_PX = 6;
const TIGHTEST_AT = 12;

/** How far each card slides under its left neighbour: none for one tab, tighter with more. */
export function tabOverlapPx(count: number): number {
  if (count <= 1) return 0;
  const step = (MAX_OVERLAP_PX - MIN_OVERLAP_PX) / (TIGHTEST_AT - 2);
  return Math.round(Math.min(MAX_OVERLAP_PX, MIN_OVERLAP_PX + (count - 2) * step));
}

interface Span {
  readonly left: number;
  readonly right: number;
}

/** Cards not wholly inside the strip's visible span (1 px of rounding allowed). */
export function hiddenTabCount(strip: Span, cards: readonly Span[]): number {
  if (strip.right - strip.left <= 0) return 0;
  return cards.filter((c) => c.left < strip.left - 1 || c.right > strip.right + 1).length;
}

/** The tabs after `id`, in order ("Close to the right"). */
export function tabsRightOf(ids: readonly string[], id: string): string[] {
  const index = ids.indexOf(id);
  return index < 0 ? [] : ids.slice(index + 1);
}
