"use client";

import { Maximize2Icon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readAppResult, textReason, type AppResultView } from "../../lib/apps/app-results";
import { appTabId } from "../../lib/apps/app-tabs";
import { useArtifactPanel } from "../chat/artifact-state";
import type { OnSide } from "./app-side-line";
import { AppFrame, INLINE_HEIGHT, TEARDOWN_MS, type AppFrameHandle } from "./app-frame";
import { useThreadApps, type ThreadApps } from "./thread-apps";
import { useAppComposer } from "./use-app-composer";
import { useAutoOpenApp } from "./use-app-placement";
import { lookupAppResult, useAppWhere } from "./use-app-answer";

/**
 * An MCP App in its tool card (KOBE-438, spec MA3, MA10): the pinned template rendered with the
 * stored result of this tool call, under the viewer's own principal. Or the text card's one-line
 * reason when the server says this viewer gets text.
 *
 * - Frames load only within one viewport of the visible area and are torn down (after
 *   `ui/resource-teardown`) beyond three; a torn-down card keeps its last height.
 * - At most 3 live per thread; further cards say "Show app", and a click retires the frame least
 *   recently in view.
 * - Expand moves the app into the artifact column (one live frame per card): until the tab
 *   closes the card shows nothing and its host's header is one line that brings the tab forward
 *   (KOBE-976, `onSide`, `app-side-line.tsx`). An app a site admin placed there opens so by
 *   itself (KOBE-531, `use-app-placement.ts`). An expanded app keeps its card's slot
 *   (review LOW-4): retiring it closes the tab.
 * - The app's tool-input is the stored input the upstream ran (review LOW-2), not Pi's entry.
 * - A reload rebuilds the app from the stored result; nothing calls the upstream.
 */
const NEAR = "100% 0px";
const FAR = "300% 0px";

/** The conversation's scroller: the margins below are measured against it (KOBE-445). */
const SCROLLER = '[data-kaiju-scroll="messages"]';

/** Whether the element is within `margin` of the viewport (no observer: always). */
function useWithin(ref: React.RefObject<HTMLElement | null>, margin: string): boolean {
  const [within, setWithin] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    // With the window as root, the margins never apply inside the scrolling conversation (the
    // scroller clips the target first): a card above the fold after a reload never came near.
    const observer = new IntersectionObserver(
      (entries) => setWithin(entries.some((e) => e.isIntersecting)),
      { root: el.closest(SCROLLER), rootMargin: margin },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, margin]);
  return within;
}

export function ToolCardApp({
  toolCallId,
  hasMarker,
  onSide,
}: {
  readonly toolCallId: string;
  /** The live tool result carried an `app` marker (the list may not have it yet). */
  readonly hasMarker: boolean;
  /** Told when the app opens in the side column and when it leaves it (KOBE-976). */
  readonly onSide?: OnSide;
}) {
  const apps = useThreadApps();
  const where = useAppWhere();
  const view = apps ? lookupAppResult(apps, where, toolCallId) : undefined;
  if (!apps || !view) {
    return hasMarker ? <AppPlaceholder height={INLINE_HEIGHT} label="Loading app" /> : null;
  }
  if (view.view !== "app") {
    return (
      <p
        className="text-muted-foreground border-t px-3 py-2 text-xs"
        data-kaiju-app-text={view.reason}
      >
        {textReason(view)}
      </p>
    );
  }
  return <LiveApp apps={apps} view={view} onSide={onSide} />;
}

export function AppPlaceholder({
  height,
  label,
  onShow,
}: {
  readonly height: number;
  readonly label: string;
  readonly onShow?: () => void;
}) {
  return (
    <div
      className="text-muted-foreground flex items-center justify-center border-t text-xs"
      style={{ height }}
      data-kaiju-app-placeholder
    >
      {onShow ? (
        <button type="button" className="underline" onClick={onShow}>
          {label}
        </button>
      ) : (
        <span>{label}</span>
      )}
    </div>
  );
}

export function LiveApp({
  apps,
  view,
  onSide,
}: {
  readonly apps: ThreadApps;
  readonly view: AppResultView;
  /** Told when the app opens in the side column and when it leaves it (KOBE-976). */
  readonly onSide?: OnSide | undefined;
}) {
  const panel = useArtifactPanel();
  const box = useRef<HTMLDivElement>(null);
  const handle = useRef<AppFrameHandle>(null);
  const near = useWithin(box, NEAR);
  const within = useWithin(box, FAR);
  const cardKey = view.resultRef;
  const expanded = panel?.tabs.open.includes(appTabId(cardKey)) ?? false;
  const slotted = apps.live.includes(cardKey);
  const [result, setResult] = useState<Record<string, unknown> | "failed" | null>(null);
  const [input, setInput] = useState<Record<string, unknown> | undefined>(undefined);
  const [mounted, setMounted] = useState(false);
  const [height, setHeight] = useState(INLINE_HEIGHT);
  const { take, release, threadId, teamId, markFailed } = apps;

  // Near the viewport: ask for a slot; far beyond it: give it back.
  useEffect(() => {
    if (near) take(cardKey, false);
  }, [near, take, cardKey]);
  useEffect(() => {
    if (!within && !expanded) release(cardKey);
  }, [within, expanded, release, cardKey]);
  // An expanded app holds its card's slot; when another card retires it, its tab closes.
  const held = useRef(false);
  useEffect(() => {
    if (!expanded) held.current = false;
    else if (slotted) held.current = true;
    else if (held.current) {
      held.current = false;
      panel?.closeTab(appTabId(cardKey));
    }
  }, [expanded, slotted, panel, cardKey]);
  useEffect(() => () => release(cardKey), [release, cardKey]);

  const app = useMemo(
    () => ({
      appId: view.appId,
      connectorName: view.connectorName,
      title: view.app?.title ?? view.tool,
      sha256: view.templateSha256,
    }),
    [view],
  );
  const spec = useMemo(
    () =>
      result === null || result === "failed"
        ? null
        : { cardKey, app, connectorId: view.connectorId, toolInput: input, toolResult: result },
    [result, cardKey, app, view.connectorId, input],
  );
  const placing = useAutoOpenApp({
    apps,
    panel,
    cardKey,
    placement: view.app?.placement,
    spec,
    expanded,
  });

  // The stored result, read once (a reload rebuilds from it; the upstream is never called).
  const wanted = slotted || expanded || placing;
  useEffect(() => {
    if (!wanted || result !== null || threadId === null) return;
    let alive = true;
    void readAppResult(threadId, view.resultRef, teamId).then((read) => {
      if (!alive) return;
      if (read.ok && read.input !== null) setInput(read.input);
      setResult(read.ok ? read.result : "failed");
    });
    return () => {
      alive = false;
    };
  }, [wanted, result, threadId, teamId, view.resultRef]);

  // A result that could not be read: the answer shows as before (KOBE-608), text and all.
  useEffect(() => {
    if (result === "failed") markFailed(cardKey);
  }, [result, markFailed, cardKey]);

  // Mount when live inline; before removing a frame, send it ui/resource-teardown.
  const live = slotted && !expanded && result !== null && result !== "failed";
  useEffect(() => {
    if (live && !mounted) setMounted(true);
    if (!live && mounted) {
      let alive = true;
      const done = handle.current?.teardown(TEARDOWN_MS) ?? Promise.resolve(false);
      void done.finally(() => {
        if (alive) setMounted(false);
      });
      return () => {
        alive = false;
      };
    }
    return undefined;
  }, [live, mounted]);

  // Expand, and the one line's click while open in the side column: the tab opens (again, if it
  // closed meanwhile) and comes forward, the column shown.
  const expand = useCallback(() => {
    const open = spec ?? panel?.appTabs.get(appTabId(cardKey));
    if (!panel || !open) return;
    take(cardKey, true);
    panel.openApp(open);
  }, [panel, spec, cardKey, take]);
  const expandRef = useRef(expand);
  expandRef.current = expand;
  // Expand unmounts its button: the line that replaces it takes the focus (review).
  const byExpand = useRef(false);
  useEffect(() => {
    onSide?.(expanded ? { show: () => expandRef.current(), focus: byExpand.current } : null);
    if (expanded) byExpand.current = false;
  }, [expanded, onSide]);
  useEffect(() => () => onSide?.(null), [onSide]);
  const composer = useAppComposer({
    appId: view.appId,
    connectorId: view.connectorId,
    templateSha256: view.templateSha256,
    title: app.title,
  });

  // Open in the side column: nothing here; the host's header is the card's one line.
  if (expanded) return <div ref={box} data-kaiju-app-card={cardKey} data-kaiju-app-side />;
  let body;
  if (result === "failed") {
    body = (
      <p className="text-muted-foreground border-t px-3 py-2 text-xs">
        This app could not be loaded. The text result is above.
      </p>
    );
  } else if (mounted && result !== null) {
    body = (
      <AppFrame
        ref={handle}
        app={app}
        teamId={teamId}
        cardKey={cardKey}
        placement="inline"
        threadId={threadId}
        toolInput={input}
        onMessage={composer.onMessage}
        onModelContext={composer.onModelContext}
        onDrag={composer.onDrag}
        toolResult={result}
        initialHeight={height}
        onHeight={setHeight}
      />
    );
  } else if (!slotted && near) {
    body = <AppPlaceholder height={height} label="Show app" onShow={() => take(cardKey, true)} />;
  } else {
    body = <AppPlaceholder height={height} label="Loading app" />;
  }

  return (
    <div ref={box} className="border-t" data-kaiju-app-card={cardKey}>
      {result !== null && result !== "failed" && panel && (
        <div className="flex justify-end px-2 py-1">
          <button
            type="button"
            className="text-muted-foreground inline-flex items-center gap-1 text-xs"
            onClick={() => {
              byExpand.current = true;
              expand();
            }}
          >
            <Maximize2Icon aria-hidden className="size-3" />
            Expand
          </button>
        </div>
      )}
      {body}
    </div>
  );
}
