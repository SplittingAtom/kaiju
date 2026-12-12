"use client";

import { ThreadPrimitive } from "@assistant-ui/react";
import type { SmartStarterChip } from "@kaiju/protocol";
import { useEffect, useId, useState, type MouseEvent } from "react";
import { useChatSession } from "./kaiju-runtime";

/** The heading over the chips: says where they come from (spec smart-starters SS-C). */
export const SMART_STARTERS_HEADING = "Suggested in this workspace";

/** What a chip does, for screen readers: it fills the composer and sends nothing. */
export const SMART_STARTERS_HINT = "Fills the message box. Nothing is sent until you send it.";

export const STARTER_CHIP =
  "border-foreground/15 hover:bg-foreground/[0.04] focus-visible:ring-ring/50 max-w-full truncate rounded-full border border-dashed bg-transparent px-3 py-1 text-start text-sm transition-colors outline-none focus-visible:ring-2 motion-reduce:transition-none";

/** The member's chips, read once per session minute (cached by the session); none on failure. */
function useSmartStarterChips(): readonly SmartStarterChip[] {
  const session = useChatSession();
  const [chips, setChips] = useState<readonly SmartStarterChip[]>([]);
  useEffect(() => {
    let current = true;
    session.smartStarterChips().then(
      (list) => {
        if (current) setChips(list);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [session]);
  return chips;
}

/**
 * Moves the focus to this composer once the chip's text is in it: the chips go away as soon as
 * the composer holds text, and the focus must not fall back to the page.
 */
export function focusComposerOf(event: MouseEvent<HTMLElement>): void {
  const root = event.currentTarget.closest("[data-kaiju-composer]") ?? document;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => root.querySelector<HTMLTextAreaElement>("textarea")?.focus()),
  );
}

/**
 * Smart Starters (KOBE-895, spec smart-starters SS-C) on the welcome screen, under the agent's own
 * starters: at most 4 chips the server picked for this member from what the Workspace does. A chip
 * only fills the composer (never sends) and puts the focus there, so the member reviews the text
 * first. Nothing is shown while the feature is off, the list is empty or still loading; the chips
 * sit below the composer, so their arrival moves nothing above them.
 */
export function SmartStarterChips() {
  const chips = useSmartStarterChips();
  const headingId = useId();
  const hintId = useId();
  if (chips.length === 0) return null;
  return (
    <section
      aria-labelledby={headingId}
      data-kaiju-smart-starters
      className="animate-in fade-in fill-mode-both flex flex-col gap-2 duration-200 motion-reduce:animate-none"
    >
      <h2 id={headingId} className="text-muted-foreground px-1 text-xs font-medium">
        {SMART_STARTERS_HEADING}
      </h2>
      <p id={hintId} className="sr-only">
        {SMART_STARTERS_HINT}
      </p>
      <ul role="list" aria-labelledby={headingId} className="flex flex-wrap gap-2">
        {chips.map((chip) => (
          <li key={chip.id} className="max-w-full">
            <ThreadPrimitive.Suggestion prompt={chip.prompt} asChild>
              <button
                type="button"
                className={STARTER_CHIP}
                title={chip.prompt}
                aria-describedby={hintId}
                onClick={focusComposerOf}
              >
                {chip.label}
              </button>
            </ThreadPrimitive.Suggestion>
          </li>
        ))}
      </ul>
    </section>
  );
}
