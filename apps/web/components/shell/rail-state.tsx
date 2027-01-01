"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { RAIL_PANELS, RAIL_TABS, type RailPanels, type RailTab } from "@kaiju/protocol";
import { useStoredPreference, type LayoutPreferences } from "../../lib/shell/preferences";
import { railDocked } from "../../lib/shell/layout";
import { DEFAULT_RAIL_PANELS, shows, withPanel } from "../../lib/shell/rail-panels";
import { applyRailWidth, railWidthWithin, shownRailWidth } from "../../lib/shell/rail-width";
import type { SectionId } from "../../lib/shell/workspace-rail-sections";
import { IconAction } from "./icon-action";
import { useShellBand } from "./shell-band";

/**
 * The Workspace Rail's state (CE5, KOBE-198; named the Workspace Rail since KOBE-1129): collapsed (48 px) or expanded (280 px). Since KOBE-453
 * the threads are a panel over the workspace, so the rail's height is Files' alone (the stored
 * Threads share is no longer read).
 *
 * Both are per user, server-side (CE8, KOBE-202, `lib/shell/preferences.ts`): the provider applies
 * the stored values once they load (unless the member already changed that value on this page)
 * and saves the member's own changes only: the rail's toggle (Collapse, and the collapsed rail's
 * icons, the only way to expand it) and a divider release. Programmatic expansions (the bar's
 * Files, a drop) are not saved.
 *
 * Breakpoints (CE7, KOBE-201): the member's choice is the rail's state on wide windows only.
 * Below 1100 px the rail is collapsed whatever was chosen, and expanding it opens it as a drawer
 * over the shell (under 768 px the rail has no column, so the bar opens the drawer). The drawer is
 * never saved and never touches the choice, so the chosen state comes back when the window grows.
 *
 * The expanded rail's width (KOBE-305) is dragged on wide windows only and saved with the other
 * preferences (per user, server-side); collapsing keeps it, so expanding again restores it.
 *
 * Its panels (KOBE-419): the stored value says whether the sections show ("files" or "both") or
 * not ("threads", from before KOBE-453). The Files panel toggle went with the accordion
 * (KOBE-1129, WR-6): a member who had hidden it sees the collapsed strip until they expand the
 * rail, which turns it on again and saves that.
 *
 * The accordion's sections (KOBE-1129) keep their own layout per member per Workspace on the
 * server (`lib/shell/workspace-rail-layout.ts`, used by the rail); this provider only carries the
 * requests to open one (`reveal`: a shortcut, the strip, the palette) and the app sections the
 * rail lists, for the palette's "Open <app>". The older "last tab" (`rail_tab`) and picker
 * (`rail_picker`) preferences are only read now, for the first-visit layout (WR-3).
 */
export type RailSection = "threads" | "files";

/** The sections the file browser fills: asking for one lists the files. */
export const FILE_SECTIONS: ReadonlySet<string> = new Set([
  "projects",
  "shared-folders",
  "my-files",
] satisfies SectionId[]);

/** What the member can ask to see: a section, or the first app section (Browse apps). */
export type RailReveal = SectionId | "first-app";

/** An app section, for the palette's "Open <app>" (KOBE-1129, WR-7). */
export interface RailAppSectionRef {
  readonly id: SectionId;
  readonly title: string;
}

export interface RailApi {
  /** Showing the collapsed icons (48 px): the member's choice when docked, else no drawer. */
  readonly collapsed: boolean;
  /** Expanded below 1100 px: the rail is a modal drawer over the shell. */
  readonly drawer: boolean;
  /** The section the member asked to see; the rail opens and focuses it once rendered. */
  readonly revealed: { readonly section: RailReveal; readonly seq: number } | null;
  /** Collapses or expands the rail on this page only (automatic; not saved). */
  setCollapsed(collapsed: boolean): void;
  /** Closes the drawer, if open (a thread opened from it). */
  closeDrawer(): void;
  /** The member's own toggle: saved on wide screens. */
  toggle(collapsed: boolean): void;
  /** True once the member's stored layout has been applied (or failed to load). */
  readonly settled: boolean;
  /**
   * Times Files was asked for: 0 = not yet (nothing listed or woken). The Files tab coming on
   * screen asks (KOBE-461), as do Show files, Mod+Shift+F and Refresh files; each ask re-wakes.
   */
  readonly filesRequests: number;
  /**
   * Expands the rail and opens and focuses a section (the strip's icons, Mod+Shift+F,
   * Mod+Shift+X, the palette). `toggle`: the member expanded the collapsed rail with its own
   * icons (saved like `toggle`).
   */
  reveal(section: RailReveal, options?: { readonly toggle?: boolean }): void;
  /** The older "last tab" preference (KOBE-448), read for the first-visit layout only. */
  readonly legacyTab: RailTab | undefined;
  /** The app sections on screen, in order (the palette lists "Open <app>" for each). */
  readonly appSections: readonly RailAppSectionRef[];
  setAppSections(sections: readonly RailAppSectionRef[]): void;
  /** Lists the workspace and wakes the sandbox (the tab shown, Show files, refresh). */
  requestFiles(): void;
  /** The expanded rail's dragged width in px (KOBE-305); null is the default, 280 px. */
  readonly width: number | null;
  /** The member resized the rail: kept within its bounds and saved (per user, server-side). */
  setWidth(width: number): void;
  /** Back to the default width (double-click on the handle), saved as `null`. */
  resetWidth(): void;
  /**
   * The width the grid shows (KOBE-460): {@link width}, widened to at least 400 px while an app
   * section is open ({@link setPickerShown}). Only `width` is the member's, and saved.
   */
  readonly shownWidth: number | null;
  /** An app section is open: the rail (and the drawer) are widened for it. */
  readonly pickerShown: boolean;
  /** An app section is open (or no longer is): widens the rail, unsaved. */
  setPickerShown(on: boolean): void;
  /**
   * The older remembered picker (KOBE-460): an app id, null for None, undefined if never chosen.
   * Read for the first-visit layout only (WR-3).
   */
  readonly picker: string | null | undefined;
  /** Which panels show (KOBE-419): Threads, Files or both. */
  readonly panels: RailPanels;
  /** The member's toggle on the rail's top line: saved; the last panel on stays on. */
  setPanel(section: RailSection, on: boolean): void;
  /** Turns a hidden panel on, saved like its toggle (a reveal, a drop's notice). */
  showPanel(section: RailSection): void;
}

/**
 * The rail's width: the member's stored width (server-side, CE8) applied once loaded unless they
 * already resized on this page; a resize or a reset is saved (the handle is on wide windows only).
 */
function useRailWidth(
  preferences: LayoutPreferences | null,
  onSave: ((change: LayoutPreferences) => void) | undefined,
) {
  const stored = useStoredPreference<number | null>({
    initial: null,
    ready: preferences !== null,
    resolve: () => applyRailWidth(preferences?.railWidth),
    save: onSave && ((railWidth) => onSave({ railWidth })),
  });
  const { commit } = stored;
  const setWidth = useCallback(
    (next: number) => {
      const within = railWidthWithin(next);
      if (within !== null) commit(within);
    },
    [commit],
  );
  const resetWidth = useCallback(() => commit(null), [commit]);
  return { width: stored.value, setWidth, resetWidth };
}

/** A stored panels value this build knows, else null (the default applies). */
function knownPanels(stored: RailPanels | undefined): RailPanels | null {
  return stored !== undefined && RAIL_PANELS.includes(stored) ? stored : null;
}

/**
 * The rail's panels (KOBE-419): the member's stored choice applied once loaded unless they already
 * changed it on this page; their toggles and the reveals that turn a hidden panel on are saved.
 */
function useRailPanels(
  preferences: LayoutPreferences | null,
  onSave: ((change: LayoutPreferences) => void) | undefined,
) {
  const stored = useStoredPreference<RailPanels>({
    initial: DEFAULT_RAIL_PANELS,
    ready: preferences !== null,
    resolve: () => knownPanels(preferences?.railPanels),
    save: onSave && ((railPanels) => onSave({ railPanels })),
  });
  const { commit, current } = stored;
  const setPanel = useCallback(
    (section: RailSection, on: boolean) => commit(withPanel(current(), section, on)),
    [commit, current],
  );
  const showPanel = useCallback(
    (section: RailSection) => {
      if (!shows(current(), section)) commit(withPanel(current(), section, true));
    },
    [commit, current],
  );
  const setSectionShown = useCallback((on: boolean) => commit(on ? "both" : "threads"), [commit]);
  return { panels: stored.value, setPanel, showPanel, setSectionShown };
}

/** The older last tab (KOBE-448), read only (WR-3's first-visit layout). */
function legacyTabOf(preferences: LayoutPreferences | null): RailTab | undefined {
  const tab = preferences?.railTab;
  return tab !== undefined && RAIL_TABS.includes(tab) ? tab : undefined;
}

const RailContext = createContext<RailApi | null>(null);

export function useRail(): RailApi | null {
  return useContext(RailContext);
}

export function RailProvider({
  children,
  preferences = null,
  onSave,
}: {
  readonly children: ReactNode;
  /** The member's stored layout (null while it loads, or outside a signed-in shell). */
  readonly preferences?: LayoutPreferences | null;
  /** Saves a change the member made (debounced by the caller). */
  readonly onSave?: (change: LayoutPreferences) => void;
}) {
  const ready = preferences !== null;
  const docked = railDocked(useShellBand());
  const chosen = useStoredPreference<boolean>({
    initial: false,
    ready,
    // The stored state is the wide-window choice; narrower bands collapse on screen only.
    resolve: () => preferences?.railCollapsed ?? null,
    save: onSave && ((railCollapsed) => onSave({ railCollapsed })),
  });
  // Set in the same pass as the stored values above, so it renders together with them.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (ready) setSettled(true);
  }, [ready]);
  // The drawer belongs to the band it opened in: a resize across the 1100 px edge closes it.
  const [drawer, setDrawer] = useState({ open: false, docked });
  if (drawer.docked !== docked) setDrawer({ open: false, docked });
  const drawerOpen = !docked && drawer.open;
  const openDrawer = useCallback((open: boolean) => setDrawer({ open, docked }), [docked]);
  const closeDrawer = useCallback(() => openDrawer(false), [openDrawer]);
  const { set: setChosen, commit: commitChosen, current: chosenNow } = chosen;
  const setCollapsed = useCallback(
    (next: boolean) => (docked ? setChosen(next) : openDrawer(!next)),
    [docked, setChosen, openDrawer],
  );
  const { width, setWidth, resetWidth } = useRailWidth(preferences, onSave);
  const { panels, setPanel, showPanel } = useRailPanels(preferences, onSave);
  // With its section hidden the rail has nothing to show: it is its 48 px strip (KOBE-453 review).
  const sectionHidden = !shows(panels, "files");
  const collapsedNow = useCallback(
    () => (docked ? chosenNow() || sectionHidden : !drawerOpen),
    [docked, chosenNow, sectionHidden, drawerOpen],
  );
  const [filesRequests, setFilesRequests] = useState(0);
  const requestFiles = useCallback(() => setFilesRequests((n) => n + 1), []);
  const [revealed, setRevealed] = useState<RailApi["revealed"]>(null);
  const legacyTab = legacyTabOf(preferences);
  const picker = preferences === null ? undefined : preferences.railPicker;
  const [appSections, setAppSections] = useState<readonly RailAppSectionRef[]>([]);
  const [pickerShown, setPickerShown] = useState(false);
  const shownWidth = shownRailWidth(width, pickerShown);
  // Only the docked rail's toggle is the member's layout; the drawer is not saved.
  // Expanding shows the section again if it was hidden (the rail had collapsed for it).
  const toggle = useCallback(
    (next: boolean) => {
      if (!next) showPanel("files");
      if (docked) commitChosen(next);
      else openDrawer(!next);
    },
    [docked, commitChosen, openDrawer, showPanel],
  );
  const reveal = useCallback(
    (section: RailReveal, options?: { readonly toggle?: boolean }) => {
      if (options?.toggle && collapsedNow()) toggle(false);
      else setCollapsed(false);
      showPanel("files");
      // The rail opens the section (saved in its layout) and focuses it.
      setRevealed((prev) => ({ section, seq: (prev?.seq ?? 0) + 1 }));
      if (FILE_SECTIONS.has(section)) setFilesRequests((n) => n + 1);
    },
    [collapsedNow, toggle, setCollapsed, showPanel],
  );
  const api = useMemo(
    () => ({
      collapsed: docked ? chosen.value || sectionHidden : !drawerOpen,
      drawer: drawerOpen,
      revealed,
      filesRequests,
      settled,
      setCollapsed,
      closeDrawer,
      toggle,
      reveal,
      requestFiles,
      width,
      setWidth,
      resetWidth,
      shownWidth,
      pickerShown,
      setPickerShown,
      picker,
      panels,
      setPanel,
      showPanel,
      legacyTab,
      appSections,
      setAppSections,
    }),
    [
      docked,
      chosen.value,
      sectionHidden,
      drawerOpen,
      revealed,
      filesRequests,
      settled,
      setCollapsed,
      closeDrawer,
      toggle,
      reveal,
      requestFiles,
      width,
      setWidth,
      resetWidth,
      shownWidth,
      pickerShown,
      picker,
      panels,
      setPanel,
      showPanel,
      legacyTab,
      appSections,
    ],
  );
  return <RailContext.Provider value={api}>{children}</RailContext.Provider>;
}

/**
 * Under 768 px the rail has no column: the bar opens it as a drawer (CE8, KOBE-201). Beside the
 * button, the active team's name (KOBE-419), so the team stays visible without opening the drawer
 * (whose header holds the selector); it truncates, with all of it as the tooltip.
 */
export function RailDrawerButton({ teamName = "" }: { readonly teamName?: string }) {
  const rail = useRail();
  const single = useShellBand() === "single";
  if (!rail || !single) return null;
  return (
    <span data-rail-drawer-opener className="flex min-w-0 items-center gap-1">
      <IconAction
        command="open-rail"
        aria-haspopup="dialog"
        aria-expanded={rail.drawer}
        onClick={() => {
          // The drawer opens with its sections, which list the files once on screen (KOBE-461).
          rail.showPanel("files");
          rail.toggle(false);
        }}
      />
      {teamName !== "" && (
        <span
          title={teamName}
          className="max-w-[min(9rem,30vw)] min-w-0 truncate text-sm font-medium"
          data-bar-team
        >
          {teamName}
        </span>
      )}
    </span>
  );
}
