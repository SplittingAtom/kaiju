"use client";

import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { appFrameUrl, callAppTool, listAppTools, requestAppLink } from "../../lib/apps/app-api";
import { APP_FRAME_SANDBOX } from "../../lib/apps/app-frame";
import { pagePoint } from "../../lib/apps/frame-drag";
import {
  frameHasUserGesture,
  OPEN_LINK_FEATURES,
  pageHasUserActivation,
} from "../../lib/apps/open-link";
import { OpenLinkDialog } from "./open-link-dialog";
import type { DisplayMode, ModelContext } from "../../lib/apps/bridge-schema";
import {
  attachHostBridge,
  type AppMessage,
  type BridgeDragEvent,
  type HostBridge,
  type OpenLinkAnswer,
  type ToolCallAnswer,
} from "../../lib/apps/host-bridge";
import { buildHostContext, type Placement } from "../../lib/apps/host-context";

/**
 * An MCP App in a sandboxed frame (KOBE-437, spec T2, T9, MA3, MA10): Kaiju's member frame route
 * (header CSP `sandbox allow-scripts`, no network), `sandbox="allow-scripts"`, no `allow`
 * permissions, no referrer, in a bordered card the app cannot cover (the host header line "App
 * from _connector_" was removed at Chris's request on 2026-11-06, T9 amended; the card's border
 * and the region's accessible name still say it is an app). Kaiju's host bridge answers only this
 * frame. MA-9 and MA-6 place it in tool cards
 * and app cards (and call `AppFrameHandle.teardown` before they remove a frame); MA-7 wires
 * `onMessage` and `onModelContext` to the composer. KOBE-460 places one picker in the rail
 * (`placement: "rail"`: it fills its section and scrolls inside it), whose calls name the thread
 * on screen (`threadId`) so the server checks it as it checks a card's thread. There a report only
 * sets the frame's height when the app's content is taller than the section (KOBE-575).
 * Expanded into the artifact column (KOBE-657) the frame always equals the column and the app
 * scrolls inside its own document: reports never size it, and the app's host context gives the
 * column's real height as `containerDimensions.maxHeight`, sent again when the column resizes.
 */
export const INLINE_HEIGHT = 360;
export const INLINE_MAX_HEIGHT = 720;
export const EXPANDED_MAX_HEIGHT = 4000;
/**
 * The rail (KOBE-575): after its section changes height, how long the frame fills it waiting for
 * the app to report again before the last taller report is applied again.
 */
export const RAIL_SETTLE_MS = 150;

export interface AppFrameApp {
  readonly appId: string;
  readonly connectorName: string;
  readonly title: string;
  /** The approved template's hash; the frame route refuses other bytes. */
  readonly sha256: string;
}

export interface AppFrameProps {
  readonly app: AppFrameApp;
  readonly teamId: string;
  /** The card this frame belongs to (a tool call or an app card entry). */
  readonly cardKey: string;
  readonly placement: Placement;
  /**
   * The thread sent with each `tools/call` (KOBE-460): a card's own thread, or the thread on
   * screen for a rail picker. The server checks the member may read it and the app's connector
   * is not off there. Read when the call is made.
   */
  readonly threadId?: string | null | undefined;
  /** Each `tools/call`'s answer from Kaiju, with the thread that call was sent for. */
  readonly onCall?: ((answer: ToolCallAnswer, threadId: string | null) => void) | undefined;
  /** Sent as `ui/notifications/tool-input` and `tool-result` once the app has initialized. */
  readonly toolInput?: Record<string, unknown> | undefined;
  readonly toolResult?: unknown;
  /** `ui/message`: insert into the composer, never send. False when there is no composer. */
  readonly onMessage?: ((message: AppMessage) => boolean) | undefined;
  /** `ui/update-model-context`: the context chip. False when refused. */
  readonly onModelContext?: ((context: ModelContext) => boolean) | undefined;
  /**
   * A pointer drag the app drives out of its frame (KOBE-553), each point already on the page:
   * the iframe's bounding rect is read again for every notification (the frame may have moved).
   */
  readonly onDrag?: ((event: BridgeDragEvent) => void) | undefined;
  /** `ui/request-display-mode`: the mode actually shown. */
  readonly onDisplayMode?: ((mode: DisplayMode) => DisplayMode) | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  /**
   * Start at this height (a card coming back keeps its last one, MA10). Ignored in the rail and
   * expanded (KOBE-657), where the frame fills its section or column.
   */
  readonly initialHeight?: number | undefined;
  /** The app's height after each size change. */
  readonly onHeight?: ((height: number) => void) | undefined;
  /**
   * Opens an app's link in a new tab (KOBE-656); tests replace it. Default: `window.open` with
   * `noopener,noreferrer`, from Kaiju's page (the frame itself may not open windows).
   */
  readonly openWindow?: ((url: string) => void) | undefined;
  /** Whether the member just acted in the frame (KOBE-656); tests replace it. */
  readonly userGesture?: ((frame: HTMLIFrameElement | null) => boolean) | undefined;
  /** Whether the page may open a tab now (user activation); tests replace it. */
  readonly userActivation?: (() => boolean) | undefined;
}

const openInNewTab = (url: string) => {
  window.open(url, "_blank", OPEN_LINK_FEATURES);
};

const DECLINED = (host: string): OpenLinkAnswer => ({
  ok: false,
  code: "link_declined",
  message: `The link to ${host} was not opened: you chose Cancel.`,
});

const BLOCKED = (host: string): OpenLinkAnswer => ({
  ok: false,
  code: "link_blocked",
  message: `The link to ${host} was not opened: click the link again.`,
});

const maxHeight = (placement: Placement) =>
  placement === "inline" ? INLINE_MAX_HEIGHT : EXPANDED_MAX_HEIGHT;

/**
 * `containerDimensions.maxHeight` for the host context: the column's real height when expanded
 * and laid out (KOBE-657), otherwise the placement's cap.
 */
function containerMaxHeight(placement: Placement, frame: HTMLIFrameElement | null): number {
  const laidOut = frame?.clientHeight ?? 0;
  return placement === "expanded" && laidOut > 0 ? laidOut : maxHeight(placement);
}

/**
 * The rail frame's explicit height for a report, or null to fill the section: only a report taller
 * than the section by more than 1 px (the SDK reports Math.ceil(document height)) sets one, and a
 * section with no layout yet (hidden tab, height 0) never pins the frame (KOBE-575).
 */
function railFrameHeight(report: number, room: number): number | null {
  return room > 0 && report > room + 1 ? report : null;
}

/** Set on the iframe while Kaiju's host bridge listens for it. */
export const BRIDGE_ATTACHED_ATTR = "data-kaiju-app-bridge";

/** What an owner may do with a live frame (review LOW-4, coordinator decision 2). */
export interface AppFrameHandle {
  /**
   * Sends `ui/resource-teardown` and resolves once the app answered (true) or `timeoutMs`
   * passed (false). Owners call it before they remove a frame: scrolling far out of view, an
   * expanded tab closing, a team switch, sign-out or drift (spec §7).
   */
  teardown(timeoutMs?: number): Promise<boolean>;
}

/** How long an owner waits for an app to answer `ui/resource-teardown` by default. */
export const TEARDOWN_MS = 500;

/**
 * A fresh browsing context for every (app, team, bytes, card): changing any of them remounts
 * the iframe, so an old document can never receive another card's data or call through another
 * app's bridge while the new one loads (review MEDIUM-1).
 */
export function frameKey(app: AppFrameApp, teamId: string, cardKey: string): string {
  return `${app.appId}:${teamId}:${app.sha256}:${cardKey}`;
}

export function AppFrame(props: AppFrameProps & { readonly ref?: Ref<AppFrameHandle> }) {
  const { app, teamId, cardKey, ref } = props;
  const bridge = useRef<HostBridge | null>(null);
  useImperativeHandle(
    ref,
    () => ({
      teardown: (timeoutMs = TEARDOWN_MS) =>
        bridge.current?.teardown(timeoutMs) ?? Promise.resolve(false),
    }),
    [],
  );
  // The rail and the artifact column (KOBE-657) both give the frame their full height.
  const fill = props.placement !== "inline";
  return (
    <section
      className={`flex flex-col overflow-hidden rounded-md border border-border bg-card focus:outline-none${
        fill ? " min-h-0 flex-1" : ""
      }`}
      data-kaiju-app-frame={app.appId}
      // Focus lands here after Kaiju's link question, never back in the frame (KOBE-656).
      tabIndex={-1}
      aria-label={`${app.title}, an app from ${app.connectorName}`}
    >
      <FrameInstance key={frameKey(app, teamId, cardKey)} {...props} bridgeRef={bridge} />
    </section>
  );
}

function FrameInstance(
  props: AppFrameProps & { readonly bridgeRef: RefObject<HostBridge | null> },
) {
  const { app, teamId, placement, bridgeRef } = props;
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useRef<HostBridge | null>(null);
  const [height, setHeight] = useState(() =>
    Math.min(props.initialHeight ?? INLINE_HEIGHT, maxHeight(placement)),
  );
  // The rail (KOBE-575): the scrolling section, the reported height while it is taller than the
  // section (null: the frame fills the section), the app's last report, and the pending re-apply
  // after a section resize.
  const scroll = useRef<HTMLDivElement>(null);
  const [railHeight, setRailHeight] = useState<number | null>(null);
  const lastReport = useRef<number | null>(null);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The latest props for the bridge's handlers, without re-attaching it on every render.
  const latest = useRef(props);
  latest.current = props;
  // An app's link outside its connector's allowlist waits for the member's answer (KOBE-656).
  const [linkAsk, setLinkAsk] = useState<{ appTitle: string; host: string } | null>(null);
  const linkAnswer = useRef<((open: boolean) => void) | null>(null);
  const answerLink = (open: boolean) => {
    const resolve = linkAnswer.current;
    linkAnswer.current = null;
    setLinkAsk(null);
    resolve?.(open);
  };
  // Fixed for this instance: the key changes whenever any of them does.
  const [fixed] = useState(() => ({
    appId: app.appId,
    teamId,
    src: appFrameUrl(app.appId, teamId, app.sha256),
  }));

  useEffect(() => {
    const current = () => latest.current;
    const fetchFn = (...args: Parameters<typeof fetch>) => (current().fetchFn ?? fetch)(...args);
    const { appId, teamId: team } = fixed;
    const askMember = (host: string) =>
      new Promise<boolean>((resolve) => {
        linkAnswer.current?.(false);
        linkAnswer.current = resolve;
        setLinkAsk({ appTitle: current().app.title, host });
      });
    const openLink = async (url: string): Promise<OpenLinkAnswer> => {
      const asked = await requestAppLink(
        appId,
        team,
        url,
        { confirmed: false, opened: false },
        fetchFn,
      );
      if (!asked.ok) return asked;
      const confirmed = asked.decision === "confirm";
      if (confirmed && !(await askMember(asked.host))) return DECLINED(asked.host);
      // A popup blocker would drop the tab without telling us: open only while the page still
      // holds the member's activation, so only a real open is reported and audited (review 4).
      if (!(current().userActivation ?? pageHasUserActivation)()) return BLOCKED(asked.host);
      (current().openWindow ?? openInNewTab)(url);
      await requestAppLink(appId, team, url, { confirmed, opened: true }, fetchFn);
      return { ok: true };
    };
    const attached = attachHostBridge(window, {
      frame: () => frame.current?.contentWindow ?? null,
      userGesture: () => (current().userGesture ?? frameHasUserGesture)(frame.current),
      hostContext: () =>
        buildHostContext(current().placement, {
          width: frame.current?.clientWidth ?? 0,
          maxHeight: containerMaxHeight(current().placement, frame.current),
        }),
      handlers: {
        callTool: async (name, args) => {
          // The thread is the one this call goes for, kept across the await (review LOW-3).
          const thread = current().threadId ?? null;
          const answer = await callAppTool(appId, team, name, args, fetchFn, thread);
          current().onCall?.(answer, thread);
          return answer;
        },
        listTools: () => listAppTools(appId, team, fetchFn),
        openLink,
        message: (message) => current().onMessage?.(message) ?? false,
        updateModelContext: (context) => current().onModelContext?.(context) ?? false,
        requestDisplayMode: (mode) =>
          current().onDisplayMode?.(mode) ??
          (current().placement === "expanded" ? "fullscreen" : "inline"),
        sizeChanged: ({ height: wanted }) => {
          if (wanted === undefined) return;
          const next = Math.min(Math.max(Math.round(wanted), 1), maxHeight(current().placement));
          const section = scroll.current;
          if (current().placement === "rail" && section !== null) {
            lastReport.current = next;
            if (settle.current !== null) clearTimeout(settle.current);
            settle.current = null;
            setRailHeight(railFrameHeight(next, section.clientHeight));
          } else {
            setHeight(next);
          }
          current().onHeight?.(next);
        },
        drag: (event) => {
          const onDrag = current().onDrag;
          if (onDrag === undefined) return;
          if (event.phase === "cancel") return onDrag(event);
          const rect = frame.current?.getBoundingClientRect() ?? { left: 0, top: 0 };
          onDrag({ ...event, ...pagePoint(rect, event.x, event.y) });
        },
        initialized: () => {
          const { toolInput, toolResult } = current();
          if (toolInput !== undefined) {
            attached.notify("ui/notifications/tool-input", { arguments: toolInput });
          }
          if (toolResult !== undefined) attached.notify("ui/notifications/tool-result", toolResult);
        },
      },
    });
    bridge.current = attached;
    bridgeRef.current = attached;
    // The frame says when its bridge listens (KOBE-415): a message the app posts earlier is lost,
    // so tests wait on this rather than on time.
    const element = frame.current;
    element?.setAttribute(BRIDGE_ATTACHED_ATTR, "");
    return () => {
      element?.removeAttribute(BRIDGE_ATTACHED_ATTR);
      if (bridgeRef.current === attached) bridgeRef.current = null;
      bridge.current = null;
      attached.detach();
      linkAnswer.current?.(false);
      linkAnswer.current = null;
    };
  }, [fixed, bridgeRef]);

  // Every removal (scrolled away, a closed tab, a thread or team switch, another branch) tells
  // the app first (spec §7, review LOW-3): a layout cleanup runs while the iframe is still in the
  // page, before the bridge detaches. Owners that can wait use `AppFrameHandle.teardown`.
  useLayoutEffect(
    () => () => {
      void bridge.current?.teardown(0);
    },
    [],
  );

  // When the rail section changes height the frame fills it again: an app sized by its viewport
  // (the picker's 100vh) would otherwise re-report the old height and keep a stale scroll. If no
  // report arrives within RAIL_SETTLE_MS (a content-sized app whose document did not change),
  // its last report is applied again when it is still taller than the section (KOBE-575).
  useEffect(() => {
    const element = scroll.current;
    if (element === null || typeof ResizeObserver === "undefined") return;
    let last = element.clientHeight;
    const cancel = () => {
      if (settle.current !== null) clearTimeout(settle.current);
      settle.current = null;
    };
    const observer = new ResizeObserver(() => {
      if (element.clientHeight === last) return;
      last = element.clientHeight;
      setRailHeight(null);
      cancel();
      settle.current = setTimeout(() => {
        settle.current = null;
        const report = lastReport.current;
        if (report !== null) setRailHeight(railFrameHeight(report, element.clientHeight));
      }, RAIL_SETTLE_MS);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancel();
    };
  }, [placement]);

  // Expanded (KOBE-657): the app learns the column's new height whenever it changes; a hidden tab
  // (no layout, height 0) sends nothing.
  useEffect(() => {
    const element = frame.current;
    if (placement !== "expanded" || element === null || typeof ResizeObserver === "undefined") {
      return;
    }
    let last = element.clientHeight;
    const observer = new ResizeObserver(() => {
      const next = element.clientHeight;
      if (next === last || next <= 0) return;
      last = next;
      bridge.current?.notify("ui/notifications/host-context-changed", {
        containerDimensions: { width: Math.round(element.clientWidth), maxHeight: next },
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [placement]);

  useEffect(() => {
    bridge.current?.notify("ui/notifications/host-context-changed", {
      displayMode: placement === "expanded" ? "fullscreen" : "inline",
    });
  }, [placement]);

  const iframe = (
    <iframe
      ref={frame}
      title={`${app.title} (app from ${app.connectorName})`}
      src={fixed.src}
      sandbox={APP_FRAME_SANDBOX}
      referrerPolicy="no-referrer"
      // Block: an inline iframe sits on the text baseline and leaves a gap under it (KOBE-575).
      className={`block w-full border-0 bg-background${
        placement === "expanded" ? " min-h-0 flex-1" : ""
      }`}
      style={
        placement === "expanded"
          ? { height: "100%" }
          : placement === "rail"
            ? { height: railHeight ?? "100%" }
            : { height }
      }
    />
  );
  const dialog = (
    <OpenLinkDialog
      ask={linkAsk}
      onAnswer={answerLink}
      focusAfter={() => frame.current?.closest<HTMLElement>("[data-kaiju-app-frame]") ?? null}
    />
  );
  // In the rail (KOBE-460) the frame fills its section and scrolls inside it, like the Files tree.
  if (placement !== "rail") {
    return (
      <>
        {iframe}
        {dialog}
      </>
    );
  }
  return (
    <div
      ref={scroll}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      data-kaiju-app-scroll
    >
      {iframe}
      {dialog}
    </div>
  );
}
