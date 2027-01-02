/**
 * The Workspace Rail's sections (KOBE-1129, WR-1..WR-3, WR-7, WR-10), their pure half: the ids and
 * order, the first-visit layout (and what an older "last tab" preference turns into), opening and
 * closing (several at once on desktop, one at a time on a phone), the share of the height each
 * open section has and the divider drag between two of them, and the accordion headers' keys.
 *
 * A layout is the member's own per Workspace, kept on the server (`/v1/team/workspace-rail`). It
 * stores section ids only: `projects`, `shared-folders`, `my-files`, `memory` and `app:<app id>` per picker app a
 * Site admin placed in the rail. Ids no longer on screen (an app removed) are kept, so the section
 * comes back as it was when the app does.
 */
import type { RailTab } from "@kaiju/protocol";

export type FixedSectionId = "projects" | "shared-folders" | "my-files" | "memory";
export type AppSectionId = `app:${string}`;
export type SectionId = FixedSectionId | AppSectionId;

export const FIXED_SECTIONS: readonly FixedSectionId[] = [
  "projects",
  "shared-folders",
  "my-files",
  "memory",
];

export const SECTION_TITLES: Readonly<Record<FixedSectionId, string>> = {
  projects: "Projects",
  "shared-folders": "Shared Folders",
  "my-files": "My Files",
  memory: "Agent Notes",
};

export interface RailLayout {
  /** The open sections (rail order is decided on screen, not by this list). */
  readonly open: readonly SectionId[];
  /** Each section's share of the height, a relative weight (1 = an equal share). */
  readonly sizes: Readonly<Record<string, number>>;
}

/** WR-3: the first visit opens Projects and My Files. */
export const FIRST_VISIT: RailLayout = { open: ["projects", "my-files"], sizes: {} };

/** Weights stay within these bounds (the server refuses others). */
export const MIN_SHARE = 0.05;
export const MAX_SHARE = 100;
/** An open section, header included, is never dragged below this (the CSS min-height, 5.5rem). */
export const MIN_SECTION_PX = 88;
/** One arrow key's step on a divider, in px. */
export const DIVIDER_STEP_PX = 24;

const SECTION_ID = /^(projects|shared-folders|my-files|memory|app:[\x21-\x7e]{1,160})$/;

export const appSectionId = (appId: string): AppSectionId => `app:${appId}`;

export const isAppSection = (id: string): id is AppSectionId => id.startsWith("app:");

export const appIdOf = (id: AppSectionId): string => id.slice("app:".length);

export function isSectionId(value: unknown): value is SectionId {
  return typeof value === "string" && SECTION_ID.test(value);
}

/**
 * The sections on screen, in rail order (WR-1; Shared Folders UI1): Projects, Shared
 * Folders, My Files, each app, then Agent Notes last (KOBE-1183; its id stays `memory`, which stored layouts hold).
 */
export function sectionOrder(
  apps: readonly string[],
  { memory }: { readonly memory: boolean },
): readonly SectionId[] {
  return [
    "projects",
    "shared-folders",
    "my-files",
    ...apps.map(appSectionId),
    ...(memory ? (["memory"] as const) : []),
  ];
}

/**
 * The layout of a member who never changed one in this Workspace (WR-3): Projects and My Files
 * open; a member whose last tab was Apps (KOBE-448) also gets their remembered picker (or, when
 * they never chose one, the first app) open; a remembered None opens no app.
 */
export function firstVisitLayout(
  legacy: { readonly tab?: RailTab | undefined; readonly picker?: string | null | undefined },
  apps: readonly string[],
): RailLayout {
  if (legacy.tab !== "apps" || legacy.picker === null) return FIRST_VISIT;
  const app =
    typeof legacy.picker === "string" && apps.includes(legacy.picker) ? legacy.picker : apps[0];
  if (app === undefined) return FIRST_VISIT;
  return { open: [...FIRST_VISIT.open, appSectionId(app)], sizes: {} };
}

/** A stored layout this build can read, else null (the first-visit default applies). */
export function readLayout(value: unknown): RailLayout | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const { open, sizes } = value as { open?: unknown; sizes?: unknown };
  if (!Array.isArray(open) || typeof sizes !== "object" || sizes === null) return null;
  const ids = [...new Set(open.filter(isSectionId))];
  const shares = Object.fromEntries(
    Object.entries(sizes as Record<string, unknown>).filter(
      (e): e is [string, number] =>
        isSectionId(e[0]) && typeof e[1] === "number" && e[1] >= MIN_SHARE && e[1] <= MAX_SHARE,
    ),
  );
  return { open: ids, sizes: shares };
}

export const isOpen = (layout: RailLayout, id: SectionId): boolean => layout.open.includes(id);

/**
 * `layout` with `id` open or closed. On a phone (`single`, WR-10) opening one closes the others;
 * on desktop several stay open (WR-2).
 */
export function withSection(
  layout: RailLayout,
  id: SectionId,
  open: boolean,
  { single = false }: { readonly single?: boolean } = {},
): RailLayout {
  if (!open) return { ...layout, open: layout.open.filter((s) => s !== id) };
  if (single) return { ...layout, open: [id] };
  return isOpen(layout, id) ? layout : { ...layout, open: [...layout.open, id] };
}

/** The open sections on screen, in rail order; on a phone only the first of them (WR-10). */
export function shownOpen(
  layout: RailLayout,
  order: readonly SectionId[],
  { single = false }: { readonly single?: boolean } = {},
): readonly SectionId[] {
  const open = order.filter((id) => isOpen(layout, id));
  return single ? open.slice(0, 1) : open;
}

export const shareOf = (layout: RailLayout, id: SectionId): number => layout.sizes[id] ?? 1;

const clampShare = (n: number) =>
  Math.round(Math.min(MAX_SHARE, Math.max(MIN_SHARE, n)) * 1000) / 1000;

/** An open section and its height in px, header included, as laid out when the drag began. */
export interface SectionHeight {
  readonly id: SectionId;
  readonly px: number;
}

/**
 * The divider under open section `above` moved `dy` px since `heights` were read (WR-2). `heights`
 * are all open sections in rail order: each one's share is written from its height, so the shares
 * say what is on screen, a section held at its minimum included, and the divider follows the
 * pointer (KOBE-1222). The section beside the divider gives way first, then the ones after it;
 * none goes under `min`.
 */
export function dragDivider(
  layout: RailLayout,
  above: SectionId,
  heights: readonly SectionHeight[],
  dy: number,
  min: number = MIN_SECTION_PX,
): RailLayout {
  const at = heights.findIndex((h) => h.id === above);
  const total = heights.reduce((sum, h) => sum + h.px, 0);
  if (at < 0 || at === heights.length - 1 || !(total > 0) || !Number.isFinite(dy)) return layout;
  const px = heights.map((h) => h.px);
  const order = px.map((_, i) => i);
  const giving = dy > 0 ? order.slice(at + 1) : order.slice(0, at + 1).reverse();
  let moved = 0;
  for (const i of giving) {
    const take = Math.min(Math.max(0, (px[i] ?? 0) - min), Math.abs(dy) - moved);
    px[i] = (px[i] ?? 0) - take;
    moved += take;
  }
  const growing = dy > 0 ? at : at + 1;
  px[growing] = (px[growing] ?? 0) + moved;
  const sizes = heights.map((h, i) => [h.id, clampShare(((px[i] ?? 0) * px.length) / total)]);
  return { ...layout, sizes: { ...layout.sizes, ...Object.fromEntries(sizes) } };
}

/**
 * How much of the rail's height each of the `open` sections grows by. The factors add up to at
 * least 1: with less, CSS leaves the rest of the rail empty, as it did when a section that had
 * been made small was the only one still open (KOBE-1222).
 */
export function growOf(layout: RailLayout, open: readonly SectionId[], id: SectionId): number {
  const total = open.reduce((sum, s) => sum + shareOf(layout, s), 0);
  return (shareOf(layout, id) * open.length) / total;
}

/** Equal shares for the two sections beside a divider (its double-click); the others keep theirs. */
export function resetDivider(layout: RailLayout, above: SectionId, below: SectionId): RailLayout {
  const half = clampShare((shareOf(layout, above) + shareOf(layout, below)) / 2);
  return { ...layout, sizes: { ...layout.sizes, [above]: half, [below]: half } };
}

/**
 * The header a key moves to in the WAI-ARIA accordion (WR-7): Down and Up to the next and
 * previous header (wrapping), Home and End to the first and last; undefined for other keys.
 */
export function headerAfterKey(
  order: readonly SectionId[],
  current: SectionId,
  key: string,
): SectionId | undefined {
  const at = order.indexOf(current);
  if (at < 0 || order.length === 0) return undefined;
  switch (key) {
    case "ArrowDown":
      return order[(at + 1) % order.length];
    case "ArrowUp":
      return order[(at - 1 + order.length) % order.length];
    case "Home":
      return order[0];
    case "End":
      return order[order.length - 1];
    default:
      return undefined;
  }
}

/** Two layouts store the same thing (no save needed). */
export function sameLayout(a: RailLayout, b: RailLayout): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
