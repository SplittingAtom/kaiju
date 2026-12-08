"use client";

/**
 * Split conversations SC-C (KOBE-918): each of two panes collapses to a strip on the column's
 * right edge, the KOBE-913 conversation strip with its glows (steady green running, pulsing green
 * waiting, red that flashes and then stays after a failure). One collapsed leaves the other the
 * whole column (SC-4); both collapsed stack as two strips on the window's right edge and the
 * artifact column takes the width (SC-5). The rules are in `lib/shell/columns.ts`.
 *
 * The pane stays mounted (hidden) under its strip, so its draft, scroll and run carry on. Focus
 * follows, as for the column: collapsing from inside the pane moves it to the strip, expanding
 * from the strip moves it back into the pane.
 */
import { useAuiState } from "@assistant-ui/react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { initialThreadState } from "../../lib/chat/thread-state";
import { useColumns } from "../shell/column-state";
import { ThreadContextGauge } from "../shell/context-gauge";
import { IconAction } from "../shell/icon-action";
import { useFlash } from "../shell/use-flash";
import { CollapseConversationButton } from "./conversation-column";
import { ConversationStrip } from "./conversation-strip";
import { useStripStatus } from "./edge-glow";
import { useKaijuExtras } from "./kaiju-runtime";
import { paneDomId, usePane, type PaneId } from "./pane-context";
import { useSplit } from "./split-state";

const DRAFT_STATE = initialThreadState(null);
const BODY_ID = "kaiju-pane-body";

/** The pane's conversation, named for its strip (its title, or a new conversation). */
export function usePaneTitle(): string {
  const extras = useKaijuExtras();
  const listed = useAuiState((s) => s.threadListItem.title);
  const state = extras?.state ?? DRAFT_STATE;
  if (state.threadId === null) return "New conversation";
  return listed || state.summary?.title || "Untitled conversation";
}

function PaneStrip({
  pane,
  stripRef,
}: {
  readonly pane: PaneId;
  readonly stripRef: RefObject<HTMLButtonElement | null>;
}) {
  const columns = useColumns();
  const extras = useKaijuExtras();
  const title = usePaneTitle();
  const status = useStripStatus(extras?.state ?? DRAFT_STATE, `${title} collapsed`);
  const flash = useFlash(status?.glow === "error" ? (status.noticeId ?? null) : null);
  return (
    <ConversationStrip
      status={status}
      flash={flash}
      stripRef={stripRef}
      controls={paneDomId(BODY_ID, pane)}
      title={title}
      expandLabel="Open this conversation"
      shortcut={false}
      gauge={<ThreadContextGauge orientation="vertical" />}
      onExpand={() => columns?.collapsePane(pane, false)}
    />
  );
}

/**
 * A pane's body, or its strip while collapsed (only with two panes on screen side by side or
 * stacked: `ColumnsApi.panes`).
 */
export function PaneBody({ children }: { readonly children: ReactNode }) {
  const pane = usePane();
  const columns = useColumns();
  const collapsed = columns?.panes[pane] ?? false;
  const body = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const was = useRef(collapsed);
  useEffect(() => {
    if (was.current === collapsed) return;
    was.current = collapsed;
    const active = document.activeElement;
    const lost = active === null || active === document.body;
    if (collapsed && (lost || body.current?.contains(active))) strip.current?.focus();
    if (!collapsed && lost) body.current?.focus();
  }, [collapsed]);
  return (
    <>
      {collapsed && <PaneStrip pane={pane} stripRef={strip} />}
      <div
        ref={body}
        id={paneDomId(BODY_ID, pane)}
        tabIndex={-1}
        hidden={collapsed}
        data-kaiju-pane-body=""
        className={`flex min-h-0 min-w-0 flex-1 flex-col focus:outline-none ${collapsed ? "hidden" : ""}`}
      >
        {children}
      </div>
    </>
  );
}

/**
 * Collapse this pane (KOBE-918), at the start of its header where the single conversation has
 * its own collapse button. Absent while the other pane is collapsed and there is no artifact
 * column (nothing would be left to read).
 */
export function CollapsePaneButton() {
  const pane = usePane();
  const columns = useColumns();
  if (!columns || columns.paneBlocker(pane) !== null) return null;
  return (
    <IconAction
      command="collapse-pane"
      size="sm"
      side="right"
      aria-expanded
      aria-controls={paneDomId(BODY_ID, pane)}
      onClick={() => columns.collapsePane(pane, true)}
    />
  );
}

/**
 * The header's collapse button: with two panes on screen each collapses on its own (KOBE-918);
 * otherwise the first pane's collapses the column (KOBE-913).
 */
export function HeaderCollapseButton() {
  const split = useSplit();
  const pane = usePane();
  if (split?.split === true && split.view.kind === "split") return <CollapsePaneButton />;
  return pane === "primary" ? <CollapseConversationButton /> : null;
}
