"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { initialThreadState } from "../../lib/chat/thread-state";
import { useColumns } from "../shell/column-state";
import { ThreadContextGauge } from "../shell/context-gauge";
import { IconAction } from "../shell/icon-action";
import { useFlash } from "../shell/use-flash";
import { ConversationStrip } from "./conversation-strip";
import { useStripStatus } from "./edge-glow";
import { useKaijuExtras } from "./kaiju-runtime";
import { useSplit } from "./split-state";

const DRAFT_STATE = initialThreadState(null);
const MAIN_ID = "kaiju-chat-main";

/**
 * The conversation column (KOBE-913): the conversation itself, or its strip while the member
 * collapsed it (`ConversationStrip`, with the thread's context gauge at its bottom, KOBE-921). The
 * conversation stays mounted (hidden) under the strip, so its draft, scroll and run keep going. Focus follows: collapsing from inside moves it to the strip, expanding from the
 * strip moves it back to the conversation. With two panes on screen the column holds both panes'
 * strips instead (KOBE-918, `pane-strip.tsx`).
 */
export function ConversationColumn({
  className,
  children,
}: {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}) {
  const columns = useColumns();
  const split = useSplit();
  // Two panes on screen fold to their own strips, inside the column (KOBE-918, `PaneBody`).
  const panes = split?.split === true && split.view.kind === "split";
  const collapsed = !panes && (columns?.conversationCollapsed ?? false);
  const extras = useKaijuExtras();
  const status = useStripStatus(extras?.state ?? DRAFT_STATE);
  const flash = useFlash(collapsed && status?.glow === "error" ? (status.noticeId ?? null) : null);
  const main = useRef<HTMLElement>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const was = useRef(collapsed);
  useEffect(() => {
    if (was.current === collapsed) return;
    was.current = collapsed;
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    if (collapsed && (lost || main.current?.contains(active))) strip.current?.focus();
    if (!collapsed && lost) main.current?.focus();
  }, [collapsed]);
  return (
    <>
      {collapsed && (
        <ConversationStrip
          status={status}
          flash={flash}
          stripRef={strip}
          controls={MAIN_ID}
          gauge={<ThreadContextGauge orientation="vertical" />}
          onExpand={() => columns?.collapse("conversation", false)}
        />
      )}
      <main ref={main} id={MAIN_ID} className={className} tabIndex={-1} hidden={collapsed}>
        {children}
      </main>
    </>
  );
}

/**
 * Collapse the conversation (KOBE-913), at the start of the conversation's header (KOBE-921: the
 * outer edge, as the artifact column's sits at the end of its header): only in the chat
 * shell, where the artifact column is a column with something open in it (else nothing would be
 * left to read).
 */
export function CollapseConversationButton() {
  const columns = useColumns();
  if (!columns || columns.blocker !== null) return null;
  return (
    <IconAction
      command="collapse-conversation"
      size="sm"
      side="right"
      aria-expanded
      aria-controls={MAIN_ID}
      onClick={() => columns.collapse("conversation", true)}
    />
  );
}
