import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { command, type CommandId } from "../shell/commands";

/**
 * The artifact column's one-row file toolbar (KOBE-970): the tools a file kind contributes, and
 * which of them fold into the More (⋯) menu when the row is too narrow.
 *
 * A tool with a `fold` rank folds when needed, the lowest rank first (TB-3, TB-6): the rendered
 * HTML preview's tools, then smaller extras, History, Save As, the kernel's Start or Restart, and
 * Run last. A tool without one never folds: Save, the Rendered/Raw switch and a running kernel's
 * Interrupt (or Stop).
 */
export const FOLD = {
  /** The rendered HTML preview's tools (TB-3): width, zoom, Reload, Pick, errors. */
  preview: 10,
  /** A viewer's minor tools (PDF fit page, image actual size, notebook Add code cell). */
  extra: 20,
  history: 30,
  saveAs: 40,
  /** Start or Restart, and an idle kernel's Interrupt. */
  kernel: 50,
  /** Run, Run all: the last to fold. */
  run: 60,
} as const;

/**
 * The shortcuts the toolbar's tooltips name (KOBE-970). Each is a key of the code editor or of a
 * viewer, never one of the app's commands (`lib/shell/shortcuts.test.ts` checks).
 */
export const TOOL_SHORTCUTS = {
  save: "Mod+S",
  run: "Mod+Enter",
  runSelection: "Shift+Enter",
  zoomIn: "Mod+=",
  zoomOut: "Mod+-",
  fit: "Mod+0",
  find: "Mod+F",
} as const;

interface ToolBase {
  /** Stable key; also `data-kaiju-action` on the control. */
  readonly id: string;
  /** The accessible name and the tooltip's first line. */
  readonly label: string;
  /** Folds into More at narrow widths, lowest first; absent never folds. */
  readonly fold?: number | undefined;
  /** Tools with the same unit fold together (a viewer's Zoom out, level and Zoom in). */
  readonly unit?: string | undefined;
}

/** An icon button (the default kind). */
export interface ToolbarAction extends ToolBase {
  readonly kind?: "action" | undefined;
  /** The name while it differs from `label`: a busy "Saving…". */
  readonly text?: string | undefined;
  readonly icon?: LucideIcon | undefined;
  onSelect(): void;
  /** Shown as `aria-disabled`, so it stays focusable and its tooltip says why. */
  readonly disabled?: boolean | undefined;
  /** Why it is disabled: the tooltip's second line, and its accessible description. */
  readonly reason?: string | undefined;
  readonly busy?: boolean | undefined;
  /** A toggle (Pick an element): `aria-pressed`. */
  readonly pressed?: boolean | undefined;
  /** CE23 notation (`Mod+S`), shown in the tooltip. */
  readonly shortcut?: string | undefined;
  /** An accent dot on the icon (Save with unsaved changes, TB-1). */
  readonly dot?: boolean | undefined;
  /** A red count badge (the page's errors, TB-3). */
  readonly count?: number | undefined;
  readonly tone?: "danger" | undefined;
  /** Toggles a panel below (History, errors): `aria-expanded`. */
  readonly expanded?: boolean | undefined;
}

export interface ToolChoice {
  readonly value: string;
  readonly label: string;
  readonly icon?: LucideIcon | undefined;
  /** The tooltip of the option ("390 px wide"). */
  readonly hint?: string | undefined;
}

/** A compact dropdown of one choice (the preview's width or zoom, TB-3). */
export interface ToolbarChoice extends ToolBase {
  readonly kind: "choice";
  readonly value: string;
  readonly options: readonly ToolChoice[];
  onChoose(value: string): void;
  /** The trigger shows the option's icon, or its label as text ("100%"). */
  readonly face: "icon" | "text";
}

/**
 * Two or more inline options, one pressed (Rendered/Raw, TB-5: eye and code). Each option is its
 * own button, named by the option.
 */
export interface ToolbarSegmented extends ToolBase {
  readonly kind: "segmented";
  readonly value: string;
  readonly options: readonly ToolChoice[];
  onChoose(value: string): void;
}

/** Read-only text in the row (a zoom level); folded, it is simply left out. */
export interface ToolbarText extends ToolBase {
  readonly kind: "text";
  readonly text: string;
}

/** A control of its own (the PDF page field): one stop of the row, never folds. */
export interface ToolbarCustom extends ToolBase {
  readonly kind: "custom";
  readonly fold?: undefined;
  render(stop: CustomToolStop): ReactNode;
}

/** What a custom control spreads on its focusable element to join the row's arrow keys. */
export interface CustomToolStop {
  readonly tabIndex: number;
  readonly "data-kaiju-tool": string;
  onFocus(): void;
}

export type Tool = ToolbarAction | ToolbarChoice | ToolbarSegmented | ToolbarText | ToolbarCustom;

/** One group of the row; groups are set apart by a thin separator. */
export interface ToolGroup {
  readonly id: string;
  /** The group's accessible name ("Preview", "Kernel"). */
  readonly label?: string | undefined;
  readonly tools: readonly Tool[];
}

/** A tool as the fold sees it: its width in the row, in CSS pixels. */
export interface FoldItem {
  readonly id: string;
  readonly group: string;
  readonly width: number;
  readonly fold?: number | undefined;
  readonly unit?: string | undefined;
}

export interface FoldLayout {
  /** The width the tools may take (the row less its status and padding). */
  readonly available: number;
  /** The More button's width. */
  readonly more: number;
  /** The gap between neighbouring controls. */
  readonly gap: number;
  /** A separator between two groups, gaps included. */
  readonly separator: number;
}

function widthOf(items: readonly FoldItem[], folded: ReadonlySet<string>, l: FoldLayout): number {
  const shown = items.filter((i) => !folded.has(i.id));
  if (shown.length === 0) return 0;
  const groups = new Set(shown.map((i) => i.group)).size;
  const tools = shown.reduce((sum, i) => sum + i.width, 0);
  return tools + (shown.length - 1) * l.gap + (groups - 1) * l.separator;
}

/**
 * The ids to fold so the row fits: none when everything fits; else, with room kept for More, the
 * lowest `fold` rank first (on a tie, the one further right), one at a time until it fits or
 * nothing foldable is left.
 */
export function foldTools(items: readonly FoldItem[], layout: FoldLayout): ReadonlySet<string> {
  const folded = new Set<string>();
  if (widthOf(items, folded, layout) <= layout.available) return folded;
  const order = items
    .map((item, at) => ({ item, at }))
    .filter(({ item }) => item.fold !== undefined)
    .sort((a, b) => (a.item.fold ?? 0) - (b.item.fold ?? 0) || b.at - a.at);
  const room = layout.available - layout.more - layout.gap;
  for (const { item } of order) {
    if (folded.has(item.id)) continue;
    folded.add(item.id);
    if (item.unit !== undefined)
      for (const other of items) if (other.unit === item.unit) folded.add(other.id);
    if (widthOf(items, folded, layout) <= room) break;
  }
  return folded;
}

/** Every tool of the groups, in row order. */
export function toolsOf(groups: readonly ToolGroup[]): readonly Tool[] {
  return groups.flatMap((g) => g.tools);
}

/** What a group's tools look like without their callbacks: a change re-measures the row. */
export function toolsShape(groups: readonly ToolGroup[]): string {
  return JSON.stringify(groups, (_key, value: unknown) =>
    typeof value === "function" ? undefined : value,
  );
}

/** A registry command (a viewer's Zoom in, Find) as a toolbar action: its name and icon. */
export function commandTool(
  id: CommandId,
  rest: Omit<ToolbarAction, "id" | "label" | "icon">,
): ToolbarAction {
  const cmd = command(id);
  return { id, label: cmd.name, icon: cmd.icon, ...rest };
}
