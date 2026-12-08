"use client";

import { useAui } from "@assistant-ui/react";
import { useEffect, useState, type DragEvent, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { useChatSession } from "./kaiju-runtime";
import { ComposerFooterRow } from "./composer-parts";
import type { ThreadOpening } from "./thread-on-screen";
import panelStyles from "./composer.module.css";
import { COMPOSER_HINT_ID, COMPOSER_ID, paneDomId, usePane } from "./pane-context";

export const COMPOSER_OPENING_NOTE = "Opening the conversation…";
export const COMPOSER_OPENING_SLOW = "Still opening the conversation.";
export const COMPOSER_OPENING_DROP_REFUSED =
  "The conversation is still opening: drop it again once it shows.";
export const COMPOSER_OPENING_MENTION_REFUSED =
  "The conversation is still opening: mention the file again once it shows.";
export const COMPOSER_OPENING_INSERT_REFUSED =
  "The conversation is still opening: pick it again once it shows.";

/** How long the opening box waits before it says the conversation is still opening (review L3). */
export const OPENING_SLOW_MS = 10_000;

/**
 * The composer while a thread opened by its address loads (KOBE-866). Until assistant-ui switches
 * to that thread the runtime shows a new conversation, so a usable composer would put text, chips,
 * mentions and a model choice into the new-conversation draft, gone from the thread once it opens.
 * This box takes nothing instead: the input is disabled, its status says the conversation is
 * opening, it has no toolbar (no model picker, + menu or attach), a drop on it and a rail picker's
 * insert are refused with a note here, and a Files row's "Mention in message" with a note there.
 * A read that failed (the network) offers Try again; one that has not answered after
 * `OPENING_SLOW_MS` offers Reload; both offer Start a new conversation. The real composer replaces
 * it as soon as the thread is on screen.
 */
export function ComposerOpening({
  opening,
  footer,
}: {
  readonly opening: ThreadOpening;
  readonly footer?: ReactNode;
}) {
  const session = useChatSession();
  const aui = useAui();
  const slow = useSlow(opening.id);
  const pane = usePane();
  // The Files rail asks the composer on screen: this one refuses (the latest listener wins).
  useEffect(
    () => session.composerMentions.listen(() => COMPOSER_OPENING_MENTION_REFUSED),
    [session],
  );
  // Taken, so the browser neither inserts a drag's text nor opens a dropped file.
  const onDragOver = (e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "none";
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    opening.refuse(COMPOSER_OPENING_DROP_REFUSED);
  };
  // Try again: the runtime's public switch, which reads the thread through the adapter again.
  const retry = () => {
    opening.retry();
    aui.threads.switchToThread(opening.id);
  };
  const startNew = () => {
    opening.cancel();
    aui.threads.switchToNewThread();
  };
  const composerId = paneDomId(COMPOSER_ID, pane);
  const hintId = paneDomId(COMPOSER_HINT_ID, pane);
  const status =
    opening.error !== null
      ? `The conversation could not be opened: ${opening.error}`
      : slow
        ? COMPOSER_OPENING_SLOW
        : COMPOSER_OPENING_NOTE;
  return (
    <div className="relative flex w-full flex-col gap-2">
      <div
        data-kaiju-composer-opening
        role="group"
        aria-label="Message box"
        onDragOver={onDragOver}
        onDrop={onDrop}
        className={cn(
          panelStyles.panel,
          "border-foreground/10 bg-muted/30 flex w-full flex-col gap-2 rounded-2xl border p-2",
        )}
      >
        <label htmlFor={composerId} className="sr-only">
          Message
        </label>
        <textarea
          id={composerId}
          disabled
          rows={1}
          placeholder={COMPOSER_OPENING_NOTE}
          aria-describedby={hintId}
          className={cn(
            panelStyles.input,
            "placeholder:text-muted-foreground/60 min-h-10 w-full resize-none border-0 bg-transparent px-2.5 py-1 text-base leading-6 opacity-70 outline-none",
          )}
        />
        <div
          id={hintId}
          role="status"
          className="text-muted-foreground flex flex-col gap-1 px-2.5 text-xs"
        >
          <span>{status}</span>
          {opening.note !== "" && <span>{opening.note}</span>}
        </div>
        {(opening.error !== null || slow) && (
          <div className="flex flex-wrap gap-2 px-2.5">
            {opening.error !== null ? (
              <Button type="button" size="sm" variant="outline" onClick={retry}>
                Try again
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => window.location.reload()}
              >
                Reload
              </Button>
            )}
            <Button type="button" size="sm" variant="ghost" onClick={startNew}>
              Start a new conversation
            </Button>
          </div>
        )}
      </div>
      <ComposerFooterRow hint={null} footer={footer} />
    </div>
  );
}

/** Whether `id` has been opening for `OPENING_SLOW_MS` already. */
function useSlow(id: string): boolean {
  const [slowFor, setSlowFor] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSlowFor(id), OPENING_SLOW_MS);
    return () => clearTimeout(timer);
  }, [id]);
  return slowFor === id;
}
