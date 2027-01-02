"use client";

import {
  useEffect,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { ChevronRightIcon, type LucideIcon } from "lucide-react";
import {
  DIVIDER_STEP_PX,
  MIN_SECTION_PX,
  dragDivider,
  growOf,
  headerAfterKey,
  resetDivider,
  shareOf,
  shownOpen,
  type RailLayout,
  type SectionHeight,
  type SectionId,
} from "../../lib/shell/workspace-rail-sections";
import type { AppIcon } from "../../lib/apps/app-cards";
import { AppIconGlyph } from "../apps/app-icon";
import styles from "./workspace-rail.module.css";

/**
 * The Workspace Rail's accordion (KOBE-1129, WR-1, WR-2, WR-7, WR-9, WR-10): one header per
 * section, a WAI-ARIA accordion (each header a button with aria-expanded and aria-controls;
 * Enter and Space toggle, Up, Down, Home and End move between headers). Several sections may be
 * open at once: they share the rail's height by their weights, each scrolls on its own, and the
 * divider between two open sections drags (or moves with the arrow keys) to give one more room;
 * a double-click gives both an equal share again. On a phone (`single`) one section is open at a
 * time and fills the sheet.
 *
 * A section's content is mounted while it is open; `keepMounted` sections (Projects, My Files,
 * Memory) stay mounted, hidden, once shown, so their tree and listing survive a close. App
 * sections are not kept: their frame loads when the section opens and unloads when it closes.
 */
export interface RailSection {
  readonly id: SectionId;
  readonly title: string;
  readonly icon: LucideIcon;
  /**
   * An app section's own icon (KOBE-1134), drawn instead of `icon` when set (null: the generic
   * app icon); absent for the other sections.
   */
  readonly appIcon?: AppIcon | null | undefined;
  /** Shown after the title ("Projects 4"); null or undefined: none. */
  readonly count?: number | null | undefined;
  /** The header's actions on the right (WR-9), shown on hover and focus (always on touch). */
  readonly actions?: ReactNode;
  /** Keep the content mounted while closed (hidden) once it has been open. */
  readonly keepMounted?: boolean | undefined;
  /** Mount the content (hidden) before the section first opens (its parts live elsewhere too). */
  readonly eager?: boolean | undefined;
  /** Not on screen (Memory with memory off): no header, but `eager` content stays mounted. */
  readonly hidden?: boolean | undefined;
  readonly content: ReactNode;
}

const slug = (id: SectionId) => id.replace(/[^A-Za-z0-9_-]/g, "-");
export const sectionHeaderId = (id: SectionId) => `kaiju-rail-section-${slug(id)}-header`;
export const sectionPanelId = (id: SectionId) => `kaiju-rail-section-${slug(id)}`;

/** Moves focus to a section's header (after it opened from a shortcut or the strip). */
export function focusSectionHeader(id: SectionId): boolean {
  const el = document.getElementById(sectionHeaderId(id));
  el?.focus();
  return el !== null;
}

function SectionHeader({
  section,
  open,
  onToggle,
  onKey,
}: {
  readonly section: RailSection;
  readonly open: boolean;
  onToggle(): void;
  onKey(e: KeyboardEvent<HTMLButtonElement>): void;
}) {
  const Icon = section.icon;
  return (
    <div className={styles.accHeader} data-kaiju-section-header={section.id}>
      <h3 className={styles.accHeading}>
        <button
          type="button"
          id={sectionHeaderId(section.id)}
          aria-expanded={open}
          aria-controls={sectionPanelId(section.id)}
          className={styles.accToggle}
          onClick={onToggle}
          onKeyDown={onKey}
          title={section.title}
        >
          <ChevronRightIcon aria-hidden className={styles.accChevron} />
          {section.appIcon !== undefined ? (
            <AppIconGlyph icon={section.appIcon} className={styles.accIcon} />
          ) : (
            <Icon aria-hidden className={styles.accIcon} />
          )}
          <span className={styles.accTitle}>{section.title}</span>
          {section.count != null && (
            <span className={styles.accCount} aria-label={`, ${section.count}`}>
              {section.count}
            </span>
          )}
        </button>
      </h3>
      {section.actions !== undefined && (
        <div className={styles.accActions} data-kaiju-section-actions>
          {section.actions}
        </div>
      )}
    </div>
  );
}

interface Measured {
  readonly heights: readonly SectionHeight[];
  /** The least an open section can be, in px: the style sheet's, which follows the text size. */
  readonly min: number;
}

/** The open sections as laid out now, headers included: what their shares divide. */
function measureSections(open: readonly SectionId[]): Measured {
  const found = open.map((id) => ({
    id,
    el: document.getElementById(sectionPanelId(id))?.parentElement,
  }));
  const first = found[0]?.el;
  return {
    heights: found.map(({ id, el }) => ({ id, px: el?.getBoundingClientRect().height ?? 0 })),
    min: (first && Number.parseFloat(getComputedStyle(first).minHeight)) || MIN_SECTION_PX,
  };
}

/**
 * The divider under an open section with another open one below it (WR-2): a separator that
 * drags with the pointer or moves DIVIDER_STEP_PX per arrow key, saved on release.
 */
function Divider({
  above,
  below,
  open,
  layout,
  onResize,
  label,
}: {
  readonly above: SectionId;
  readonly below: SectionId;
  /** All open sections, in rail order. */
  readonly open: readonly SectionId[];
  readonly layout: RailLayout;
  onResize(next: RailLayout): void;
  readonly label: string;
}) {
  const drag = useRef<{ readonly y: number; readonly from: Measured } | null>(null);
  const measure = () => measureSections(open);
  const total = shareOf(layout, above) + shareOf(layout, below);
  const now = Math.round((shareOf(layout, above) / total) * 100);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { y: e.clientY, from: measure() };
  };
  // Always from where the drag began: what is on screen may be a render behind the pointer.
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current === null) return;
    const { y, from } = drag.current;
    onResize(dragDivider(layout, above, from.heights, e.clientY - y, from.min));
  };
  const end = () => {
    drag.current = null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const dy =
      e.key === "ArrowDown" ? DIVIDER_STEP_PX : e.key === "ArrowUp" ? -DIVIDER_STEP_PX : null;
    if (dy === null) return;
    e.preventDefault();
    const { heights, min } = measure();
    onResize(dragDivider(layout, above, heights, dy, min));
  };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={now}
      aria-controls={`${sectionPanelId(above)} ${sectionPanelId(below)}`}
      className={styles.accDivider}
      data-kaiju-section-divider={`${above}|${below}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onResize(resetDivider(layout, above, below))}
      onKeyDown={onKeyDown}
    />
  );
}

export function RailAccordion({
  sections,
  layout,
  single,
  onToggle,
  onResize,
}: {
  readonly sections: readonly RailSection[];
  readonly layout: RailLayout;
  /** A phone (WR-10): one section open at a time, filling the sheet. */
  readonly single: boolean;
  onToggle(id: SectionId, open: boolean): void;
  onResize(next: RailLayout): void;
}) {
  const order = sections.filter((s) => s.hidden !== true).map((s) => s.id);
  const open = shownOpen(layout, order, { single });
  // Sections once shown keep their content mounted (keepMounted): remember which were.
  const shown = useRef(new Set<SectionId>());
  for (const id of open) shown.current.add(id);
  useEffect(() => {
    // A section no longer listed (an app removed) is forgotten.
    for (const id of shown.current) if (!order.includes(id)) shown.current.delete(id);
  });
  const onKey = (current: SectionId) => (e: KeyboardEvent<HTMLButtonElement>) => {
    const next = headerAfterKey(order, current, e.key);
    if (next === undefined) return;
    e.preventDefault();
    focusSectionHeader(next);
  };
  return (
    <div className={styles.accordion} data-kaiju-accordion={single ? "single" : "multi"}>
      {sections.map((section) => {
        const isShown = open.includes(section.id);
        const at = open.indexOf(section.id);
        const nextOpen = at >= 0 ? open[at + 1] : undefined;
        const mounted =
          isShown ||
          section.eager === true ||
          (section.keepMounted === true && shown.current.has(section.id));
        const style: CSSProperties | undefined = isShown
          ? { flexGrow: growOf(layout, open, section.id) }
          : undefined;
        return (
          <div
            key={section.id}
            className={styles.accSection}
            data-kaiju-section={section.id}
            hidden={section.hidden === true}
            {...(isShown ? { "data-open": "" } : {})}
            style={style}
          >
            <SectionHeader
              section={section}
              open={isShown}
              onToggle={() => onToggle(section.id, !isShown)}
              onKey={onKey(section.id)}
            />
            <div
              id={sectionPanelId(section.id)}
              role="region"
              aria-labelledby={sectionHeaderId(section.id)}
              tabIndex={-1}
              className={styles.accPanel}
              hidden={!isShown}
            >
              {mounted && section.content}
            </div>
            {nextOpen !== undefined && (
              <Divider
                above={section.id}
                below={nextOpen}
                open={open}
                layout={layout}
                onResize={onResize}
                label={`Resize ${section.title} and ${sections.find((s) => s.id === nextOpen)?.title ?? ""}`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
