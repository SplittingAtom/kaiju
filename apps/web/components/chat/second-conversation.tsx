"use client";

/**
 * The second pane's conversation as the Workspace Rail needs it (KOBE-1209): the rail is outside
 * the panes and acts on the focused one, but only the first pane's providers are around it.
 */
import { useAui } from "@assistant-ui/react";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { isThreadRunning, queuedRuns } from "../../lib/chat/thread-state";
import type { ThreadSummary } from "../../lib/chat/types";
import { useKaijuExtras } from "./kaiju-runtime";
import { ThreadOnScreenContext } from "./thread-on-screen";
import { useEndDraftProject } from "./use-draft-project";

export interface ConversationOnScreen {
  /** Null: a new conversation. */
  readonly threadId: string | null;
  readonly summary: ThreadSummary | undefined;
  /** A run uses it now or is waiting to. */
  readonly busy: boolean;
  /** New conversation in this pane. */
  startNew(): void;
}

/** The conversation of the pane this is called in (outside the panes: the first one's). */
export function useOwnConversation(): ConversationOnScreen {
  const aui = useAui();
  const state = useKaijuExtras()?.state;
  const threadId = useContext(ThreadOnScreenContext) ?? null;
  const endDraft = useEndDraftProject();
  const summary = state?.summary;
  const busy =
    summary?.status === "running" ||
    (state !== undefined && (isThreadRunning(state) || queuedRuns(state).length > 0));
  const startNew = useCallback(() => {
    endDraft();
    aui.threads.switchToNewThread();
  }, [endDraft, aui]);
  return useMemo(
    () => ({ threadId, summary, busy, startNew }),
    [threadId, summary, busy, startNew],
  );
}

type Publish = (conversation: ConversationOnScreen | null) => void;

const SecondContext = createContext<ConversationOnScreen | null>(null);
const PublishContext = createContext<Publish | null>(null);

export function SecondConversationProvider({ children }: { readonly children: ReactNode }) {
  const [second, setSecond] = useState<ConversationOnScreen | null>(null);
  return (
    <PublishContext value={setSecond}>
      <SecondContext value={second}>{children}</SecondContext>
    </PublishContext>
  );
}

/** Rendered in the second pane. */
export function PublishSecondConversation() {
  const own = useOwnConversation();
  const publish = useContext(PublishContext);
  useLayoutEffect(() => publish?.(own), [publish, own]);
  useLayoutEffect(() => () => publish?.(null), [publish]);
  return null;
}

/** Null without a second pane. */
export function useSecondConversation(): ConversationOnScreen | null {
  return useContext(SecondContext);
}
