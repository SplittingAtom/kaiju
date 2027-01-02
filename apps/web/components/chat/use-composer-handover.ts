"use client";

import { useAui } from "@assistant-ui/react";
import { useEffect, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import type { ThreadController } from "../../lib/chat/thread-controller";
import { useChatSession } from "./kaiju-runtime";

/**
 * The composer's side of a draft handover (KOBE-940, `lib/chat/draft-handover.ts`): its text can
 * be read while it shows `draft`, and a text handed to `draft` replaces its own, whether handed
 * now or before the composer came to show that draft. A message that was not sent, whose own composer
 * is gone, goes ahead of what is written here, with its error (KOBE-1209).
 */
export function useComposerHandover(draft: string, controller: ThreadController | null): void {
  const aui = useAui();
  const { composerTexts } = useChatSession();
  /** Why a text that came here was not sent: shown once this composer's controller is there. */
  const [error, setError] = useState<ApiError | null>(null);
  useEffect(() => {
    if (error === null || controller === null) return;
    controller.reportError(error);
    setError(null);
  }, [error, controller]);
  useEffect(() => {
    const read = () => aui.composer.getState().text;
    const take = () => {
      const handed = composerTexts.take(draft);
      if (handed === undefined) return;
      const { text, unsent } = handed;
      // As assistant-ui does in the composer that sent it: ahead of what was written since.
      aui.composer.setText(unsent ? [text, read()].filter(Boolean).join("\n") : text);
      if (unsent) setError(unsent.error);
    };
    take();
    const stopReading = composerTexts.register(draft, read);
    const stopListening = composerTexts.subscribe(take);
    return () => {
      stopReading();
      stopListening();
    };
  }, [draft, aui, composerTexts]);
}
