"use client";

import { useEffect, useState, type DragEvent, type ReactNode } from "react";
import { cn } from "../../lib/utils";
import { useChatSession } from "./kaiju-runtime";
import { ComposerFooterRow } from "./composer-parts";
import panelStyles from "./composer.module.css";

export const COMPOSER_OPENING_NOTE = "Opening the conversation…";
export const COMPOSER_OPENING_DROP_REFUSED =
  "The conversation is still opening: drop it again once it shows.";
export const COMPOSER_OPENING_MENTION_REFUSED =
  "The conversation is still opening: mention the file again once it shows.";

/**
 * The composer while a thread opened by its address loads (KOBE-866). Until assistant-ui switches
 * to that thread the runtime shows a new conversation, so a usable composer would put text, chips,
 * mentions and a model choice into the new-conversation draft, gone from the thread once it opens.
 * This box takes nothing instead: the input is disabled and says the conversation is opening, it
 * has no toolbar (no model picker, + menu or attach), a drop on it is refused with a note, and a
 * Files row's "Mention in message" is answered with a note too. The real composer replaces it as
 * soon as the thread is on screen.
 */
export function ComposerOpening({ footer }: { readonly footer?: ReactNode }) {
  const session = useChatSession();
  const [note, setNote] = useState("");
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
    setNote(COMPOSER_OPENING_DROP_REFUSED);
  };
  return (
    <div className="relative flex w-full flex-col gap-2">
      <div
        data-kaiju-composer-opening
        aria-busy="true"
        onDragOver={onDragOver}
        onDrop={onDrop}
        className={cn(
          panelStyles.panel,
          "border-foreground/10 bg-muted/30 flex w-full flex-col gap-2 rounded-2xl border p-2 opacity-70",
        )}
      >
        <label htmlFor="kaiju-composer" className="sr-only">
          Message
        </label>
        <textarea
          id="kaiju-composer"
          disabled
          rows={1}
          placeholder={COMPOSER_OPENING_NOTE}
          aria-describedby="kaiju-composer-hint"
          className={cn(
            panelStyles.input,
            "placeholder:text-muted-foreground/60 min-h-10 w-full resize-none border-0 bg-transparent px-2.5 py-1 text-base leading-6 outline-none",
          )}
        />
        <p
          id="kaiju-composer-hint"
          role="status"
          className="text-muted-foreground m-0 px-2.5 text-xs"
        >
          {note}
        </p>
      </div>
      <ComposerFooterRow hint={null} footer={footer} />
    </div>
  );
}
