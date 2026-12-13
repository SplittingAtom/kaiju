"use client";

import { PanelRightOpenIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "../../lib/utils";

/**
 * An app open in the side column (KOBE-976): its card in the conversation is one line, the host's
 * own header (the tool call's, or "You opened ..."), which brings the app's tab forward. `show`
 * opens the column if hidden and activates the tab, reopening it if it closed meanwhile.
 */
export interface SideOpen {
  readonly show: () => void;
  /** The member's Expand put it there: the line takes the focus the vanished button had. */
  readonly focus: boolean;
}

/** What a host of `LiveApp` is told: the app is open in the side column, or no longer (null). */
export type OnSide = (side: SideOpen | null) => void;

/** The words screen readers hear after the line's own text. */
export const SIDE_LABEL = "open in the side column";

/**
 * The one line: the header's content in a button, with a small open-in-side icon at its end.
 * Screen readers hear the content, then ", open in the side column".
 */
export function SideLine({
  side,
  className,
  children,
}: {
  readonly side: SideOpen;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (side.focus) ref.current?.focus();
  }, [side]);
  return (
    <button
      ref={ref}
      type="button"
      onClick={side.show}
      data-kaiju-app-side-line
      className={cn(
        "hover:bg-muted/50 hover:text-foreground flex w-full min-w-0 items-center gap-1.5 rounded-md border-0 bg-transparent text-start",
        className,
      )}
    >
      {children}
      <span className="sr-only">, {SIDE_LABEL}</span>
      <PanelRightOpenIcon aria-hidden data-kaiju-app-side-icon className="size-3.5 shrink-0" />
    </button>
  );
}
