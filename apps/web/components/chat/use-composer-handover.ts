"use client";

import { useAui } from "@assistant-ui/react";
import { useEffect } from "react";
import { useChatSession } from "./kaiju-runtime";

/**
 * The composer's side of a draft handover (KOBE-940, `lib/chat/draft-handover.ts`): its text can
 * be read while it shows `draft`, and a text handed to `draft` replaces its own, whether handed
 * now or before the composer came to show that draft.
 */
export function useComposerHandover(draft: string): void {
  const aui = useAui();
  const { composerTexts } = useChatSession();
  useEffect(() => {
    const take = () => {
      const text = composerTexts.take(draft);
      if (text !== undefined) aui.composer.setText(text);
    };
    take();
    const stopReading = composerTexts.register(draft, () => aui.composer.getState().text);
    const stopListening = composerTexts.subscribe(take);
    return () => {
      stopReading();
      stopListening();
    };
  }, [draft, aui, composerTexts]);
}
