import type { z } from "zod";
import {
  PROTOCOL_VERSION,
  dragPhaseOf,
  callToolParams,
  displayModeParams,
  dragCancelParams,
  dragPointParams,
  dragStartParams,
  initializeParams,
  listToolsParams,
  messageParams,
  modelContextParams,
  openLinkParams,
  notificationSchema,
  requestSchema,
  responseSchema,
  sizeChangedParams,
  type DisplayMode,
  type DragPhase,
  type ModelContext,
  type SizeChanged,
} from "./bridge-schema";
import { callQueue, roughlyTooLarge, windowCounter } from "./bridge-limits";
import { appItemsOf, type LinkedItem } from "./app-items";
import { OPEN_LINK_COOLDOWN_MS } from "./open-link";

/**
 * Kaiju's host bridge for MCP Apps (KOBE-437, spec MA2, T4, T5, §7 and §8). Kaiju's own, not the
 * ext-apps `AppBridge` (spike in docs/ledger/KOBE-437.md).
 *
 * - A message is handled only when `event.source` is the frame's own `contentWindow` and
 *   `event.origin` is `"null"` (the frame's opaque origin); everything else is ignored.
 * - Each method's params are parsed with zod; malformed requests get `-32602`, junk is dropped.
 * - The §7 table: `ui/initialize`, `tools/call` and `tools/list` (only through `handlers`, i.e.
 *   Kaiju's MA-4 endpoints), `ui/message` (composer text, never sent), `ui/update-model-context`
 *   (a chip), `ui/request-display-mode` (inline or fullscreen), size-changed, and logging
 *   (dropped, counted), and `ui/open-link` (KOBE-656, below). Everything else,
 *   `ui/download-file`, `resources/*`, `sampling/*` and `elicitation/*` included, is denied with
 *   `-32601` `{reason: "not_allowed_in_kaiju"}`.
 * - `ui/open-link {url}` (KOBE-656): an https URL without userinfo of at most 2048 characters
 *   (else `-32602`), only while `userGesture()` says the member just acted in this frame (else
 *   `-32601 {reason: "no_user_gesture"}`), one at a time and at most one per gesture
 *   ({@link OPEN_LINK_COOLDOWN_MS}); `handlers.openLink` asks Kaiju and opens the tab. Advertised
 *   as `hostCapabilities.openLinks` only when the host has that handler.
 * - Per frame: 40 messages per second in all (more are dropped unread), 64 KiB per message
 *   (checked cheaply first), 10 requests per second, tool calls one at a time with at most 4
 *   admitted (a `validation_busy` answer is retried once), results capped at 4 MiB, and
 *   `initialized` honoured once.
 * - The bridge binds to the first window `frame()` names; if that changes (a re-used iframe
 *   navigated to another app), or once detached, it neither answers nor posts (review MEDIUM-1).
 * - Kaiju's pointer-drag extension (KOBE-553, DRAG-CONTRACT.md): `kaiju/notifications/drag-start`
 *   (an item of at most {@link DRAG_ITEM_MAX} and a frame-relative point), `drag-move`, `drag-end`
 *   and `drag-cancel` go to `handlers.drag`; the same four under their old `kobe/notifications/`
 *   names mean exactly the same (KOBE-829: one live drag per frame whichever name a message uses,
 *   so an app sending both names still drops once); a move, end or cancel without a live start is
 *   ignored, any start (valid or not) cancels the live one first, and detaching cancels a live
 *   drag. A valid end or cancel of the live drag is exempt from the message budget.
 * - Replies go only to the frame's `contentWindow`, with target `"*"` (an opaque origin cannot be
 *   named), so a reply never carries anything the app is not entitled to.
 */
export const NOT_ALLOWED = "not_allowed_in_kaiju";
/** `hostInfo.name` in the `ui/initialize` answer (KOBE-829: was `kobe`; informational only). */
export const HOST_NAME = "kaiju";
export const BRIDGE_LIMITS = Object.freeze({
  messageBytes: 64 * 1024,
  messagesPerSecond: 40,
  requestsPerSecond: 10,
  callsInFlight: 4,
  resultBytes: 4 * 1024 * 1024,
});
/** `ui/message` text in UTF-8 bytes (spec §8). */
export const MESSAGE_TEXT_MAX = 4 * 1024;
/** `ui/update-model-context`, serialized (spec §8). */
export const MODEL_CONTEXT_MAX = 8 * 1024;
/** A dragged item, serialized (DRAG-CONTRACT.md). */
export const DRAG_ITEM_MAX = 8 * 1024;
/** `ui/open-link` without a recent user gesture in the frame (KOBE-656). */
export const NO_USER_GESTURE = "no_user_gesture";
const HOST_VERSION = "1";
/** One retry of a call the server's validator had no room for (review LOW-3). */
const BUSY_RETRY_MS = 250;

/** A `ui/message` for the composer: its text, or its items (which replace the text). */
export interface AppMessage {
  readonly text: string;
  readonly items: readonly LinkedItem[];
  /** resource_link blocks dropped as invalid or extra. */
  readonly dropped: number;
}

/**
 * What a `ui/message`'s content puts in the composer: its resource_links as items, which replace
 * the text (KOBE-490), else its text blocks (at most {@link MESSAGE_TEXT_MAX}); text "" and no
 * items when nothing is usable. One function for the bridge and for a Lakehouse Picker item
 * dropped on the composer (KOBE-551), so both end in the same composer state.
 */
export function appMessageOf(content: readonly Record<string, unknown>[]): AppMessage {
  const { items, dropped } = appItemsOf(content);
  if (items.length > 0) return { text: "", items, dropped };
  const text = content
    .filter((b) => b["type"] === "text" && typeof b["text"] === "string")
    .map((b) => b["text"] as string)
    .join("\n");
  const fits = new TextEncoder().encode(text).length <= MESSAGE_TEXT_MAX;
  return { text: fits ? text : "", items, dropped };
}

export type ToolCallAnswer =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly code: string; readonly message: string };
/** `ui/open-link`'s outcome: opened, or a refusal the app can show (declined, not available). */
export type OpenLinkAnswer =
  { readonly ok: true } | { readonly ok: false; readonly code: string; readonly message: string };
export type ToolListAnswer =
  | { readonly ok: true; readonly tools: readonly unknown[] }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** One phase of a pointer drag the app drives (KOBE-553), in frame-relative CSS pixels. */
export type BridgeDragEvent =
  | {
      readonly phase: "start";
      readonly item: Readonly<Record<string, unknown>>;
      readonly x: number;
      readonly y: number;
    }
  | { readonly phase: "move" | "end"; readonly x: number; readonly y: number }
  | { readonly phase: "cancel" };

export interface HostBridgeHandlers {
  /** `POST /v1/team/apps/:appId/calls` (MA-4); the server decides. */
  callTool(name: string, args: Record<string, unknown>): Promise<ToolCallAnswer>;
  /** `GET /v1/team/apps/:appId/tools`. */
  listTools(): Promise<ToolListAnswer>;
  /**
   * Insert into the composer draft, never send (MA-7): the text, or the message's items as chips
   * in its place (KOBE-490). False if there is no composer. Told also when nothing was usable
   * (`dropped` > 0, no text, no items) so the composer can say so; the app gets an error then.
   */
  message(message: AppMessage): boolean;
  /** Show or replace the context chip (MA-7). False if refused. */
  updateModelContext(context: ModelContext): boolean;
  requestDisplayMode(mode: DisplayMode): DisplayMode;
  sizeChanged(size: SizeChanged): void;
  /** The app finished `ui/initialize`: the host sends tool-input and tool-result now. */
  initialized(): void;
  /** A pointer drag out of the frame (KOBE-553); without it the notifications are dropped. */
  drag?(event: BridgeDragEvent): void;
  /**
   * `ui/open-link` (KOBE-656): ask Kaiju (allowlisted, or the member confirms) and open the URL
   * in a new tab. Without it the method is denied and `openLinks` is not advertised.
   */
  openLink?(url: string): Promise<OpenLinkAnswer>;
}

export interface HostBridgeOptions {
  /** The frame's window; messages from anything else are ignored. */
  readonly frame: () => Window | null;
  readonly handlers: HostBridgeHandlers;
  /** `hostContext` for `ui/initialize` (theme, display mode, size, locale; no identifiers). */
  readonly hostContext: () => Record<string, unknown>;
  /** Whether the member just clicked or pressed a key in this frame (KOBE-656); default: no. */
  readonly userGesture?: () => boolean;
  readonly now?: () => number;
}

export interface HostBridge {
  /** A host → app notification (`tool-input`, `tool-result`, `host-context-changed`). */
  notify(method: string, params: unknown): void;
  /** Sends `ui/resource-teardown`; true if the app answered within `timeoutMs`. */
  teardown(timeoutMs: number): Promise<boolean>;
  /** Logging notifications dropped so far (a debug counter). */
  droppedLogs(): number;
  detach(): void;
}

type Id = string | number;
type Reply = { result: unknown } | { error: { code: number; message: string; data?: unknown } };

const failure = (code: number, message: string, reason?: string): Reply => ({
  error: { code, message, ...(reason ? { data: { reason } } : {}) },
});
const DENIED = failure(-32601, "Kaiju does not offer this to apps.", NOT_ALLOWED);
const INVALID = failure(-32602, "Invalid params.");
const NO_GESTURE = failure(
  -32601,
  "Links open only right after a click or key press in the app.",
  NO_USER_GESTURE,
);

/** Serialized size in UTF-8 bytes, or undefined when it cannot be serialized. */
function sizeOf(value: unknown): number | undefined {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? 0 : new TextEncoder().encode(text).length;
  } catch {
    return undefined;
  }
}

function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> | undefined {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export function attachHostBridge(
  target: Pick<Window, "addEventListener" | "removeEventListener">,
  options: HostBridgeOptions,
): HostBridge {
  const { handlers } = options;
  const now = options.now ?? (() => Date.now());
  const messages = windowCounter(BRIDGE_LIMITS.messagesPerSecond, now);
  const requests = windowCounter(BRIDGE_LIMITS.requestsPerSecond, now);
  const calls = callQueue(BRIDGE_LIMITS.callsInFlight);
  let dropped = 0;
  let nextId = 1;
  let detached = false;
  let initialized = false;
  let dragging = false;
  /** `ui/open-link`: one in progress (a confirm dialog may be open), and when the last opened. */
  let linkPending = false;
  let lastOpenAt = Number.NEGATIVE_INFINITY;
  let bound: Window | null = null;
  const pending = new Map<Id, (ok: boolean) => void>();

  /** The frame's window while it is still the one this bridge was bound to. */
  const current = (): Window | null => {
    if (detached) return null;
    const frame = options.frame();
    if (frame !== null && bound === null) bound = frame;
    return frame !== null && frame === bound ? frame : null;
  };
  const post = (message: Record<string, unknown>) => {
    current()?.postMessage({ jsonrpc: "2.0", ...message }, "*");
  };
  const answer = (id: Id, reply: Reply) => post({ id, ...reply });

  const callOnce = async (name: string, args: Record<string, unknown>) => {
    const done = await handlers.callTool(name, args);
    if (done.ok || done.code !== "validation_busy" || detached) return done;
    await new Promise((r) => setTimeout(r, BUSY_RETRY_MS));
    return detached ? done : handlers.callTool(name, args);
  };

  const callTool = async (params: unknown): Promise<Reply> => {
    const call = parse(callToolParams, params);
    if (!call) return INVALID;
    const queued = calls.run(() => callOnce(call.name, call.arguments ?? {}));
    if (!queued) return failure(-32000, "Too many calls in flight.", "too_many_calls");
    const done = await queued;
    if (!done.ok) return failure(-32000, done.message, done.code);
    const size = sizeOf(done.result);
    if (size === undefined || size > BRIDGE_LIMITS.resultBytes) {
      return failure(-32000, "The result is too large.", "result_too_large");
    }
    return { result: done.result };
  };

  const openLink = async (params: unknown): Promise<Reply> => {
    const link = parse(openLinkParams, params);
    if (!link) return INVALID;
    const open = handlers.openLink;
    if (open === undefined) return DENIED;
    // The gesture is checked as the request arrives; one link at a time, one per gesture.
    if (linkPending || now() - lastOpenAt < OPEN_LINK_COOLDOWN_MS) return NO_GESTURE;
    if (!(options.userGesture?.() ?? false)) return NO_GESTURE;
    linkPending = true;
    try {
      const done = await open(link.url);
      return done.ok ? { result: {} } : failure(-32000, done.message, done.code);
    } finally {
      // Opened, cancelled or blocked: the gesture is spent either way (review 1).
      linkPending = false;
      lastOpenAt = now();
    }
  };

  const handleRequest = async (method: string, params: unknown): Promise<Reply> => {
    switch (method) {
      case "ui/initialize":
        if (parse(initializeParams, params) === undefined && params !== undefined) return INVALID;
        return {
          result: {
            protocolVersion: PROTOCOL_VERSION,
            hostInfo: { name: HOST_NAME, version: HOST_VERSION },
            hostCapabilities: {
              serverTools: {},
              logging: {},
              message: { text: {} },
              updateModelContext: { text: {}, structuredContent: {} },
              ...(handlers.openLink === undefined ? {} : { openLinks: {} }),
            },
            hostContext: {
              ...options.hostContext(),
              availableDisplayModes: ["inline", "fullscreen"],
            },
          },
        };
      case "tools/call":
        return callTool(params);
      case "tools/list": {
        if (params !== undefined && parse(listToolsParams, params) === undefined) return INVALID;
        const listed = await handlers.listTools();
        return listed.ok
          ? { result: { tools: listed.tools } }
          : failure(-32000, listed.message, listed.code);
      }
      case "ui/message": {
        const message = parse(messageParams, params);
        if (!message) return INVALID;
        const appMessage = appMessageOf(message.content);
        if (appMessage.items.length === 0 && appMessage.text === "") {
          if (appMessage.dropped > 0) handlers.message(appMessage);
          return INVALID;
        }
        return handlers.message(appMessage) ? { result: {} } : { result: { isError: true } };
      }
      case "ui/update-model-context": {
        const context = parse(modelContextParams, params);
        const size = context ? sizeOf(context) : undefined;
        if (!context || size === undefined || size > MODEL_CONTEXT_MAX) return INVALID;
        return handlers.updateModelContext(context) ? { result: {} } : INVALID;
      }
      case "ui/request-display-mode": {
        const wanted = parse(displayModeParams, params);
        return wanted ? { result: { mode: handlers.requestDisplayMode(wanted.mode) } } : INVALID;
      }
      case "ui/open-link":
        return openLink(params);
      default:
        return DENIED;
    }
  };

  const handleDrag = (phase: DragPhase, params: unknown) => {
    const drag = handlers.drag;
    if (drag === undefined) return;
    if (phase === "start") {
      // Any start ends the live drag first, valid or not: the app's next moves and end belong to
      // the new one, never to the old item (review 2).
      if (dragging) {
        dragging = false;
        drag({ phase: "cancel" });
      }
      const start = parse(dragStartParams, params);
      const size = start ? sizeOf(start.item) : undefined;
      if (!start || size === undefined || size > DRAG_ITEM_MAX) return;
      dragging = true;
      drag({ phase: "start", item: start.item, x: start.x, y: start.y });
      return;
    }
    if (!dragging) return;
    if (phase === "cancel") {
      if (parse(dragCancelParams, params) === undefined && params !== undefined) return;
      dragging = false;
      drag({ phase: "cancel" });
      return;
    }
    const point = parse(dragPointParams, params);
    if (!point) return;
    if (phase === "end") dragging = false;
    drag({ phase, x: point.x, y: point.y });
  };
  /**
   * A valid `drag-end` or `drag-cancel` for the live drag, handled outside the message budget:
   * it only clears state, and losing it to a burst would strand the ghost and the cue (review 3).
   * At most one per drag, since it ends the drag; anything else takes the budgeted path.
   */
  const stopsDrag = (data: unknown): DragPhase | undefined => {
    if (!dragging || handlers.drag === undefined) return undefined;
    if (roughlyTooLarge(data, BRIDGE_LIMITS.messageBytes)) return undefined;
    const notification = parse(notificationSchema, data);
    if (!notification || "id" in (data as object)) return undefined;
    const phase = dragPhaseOf(notification.method);
    const { params } = notification;
    if (phase === "end") return parse(dragPointParams, params) !== undefined ? phase : undefined;
    if (phase === "cancel") {
      return params === undefined || parse(dragCancelParams, params) !== undefined
        ? phase
        : undefined;
    }
    return undefined;
  };

  const handleNotification = (method: string, params: unknown) => {
    const phase = dragPhaseOf(method);
    if (phase !== undefined) {
      handleDrag(phase, params);
    } else if (method === "ui/notifications/size-changed") {
      const size = parse(sizeChangedParams, params);
      if (size) handlers.sizeChanged(size);
    } else if (method === "ui/notifications/initialized") {
      // Once per frame: each one would post the card's input and result again (review LOW-1).
      if (initialized) return;
      initialized = true;
      handlers.initialized();
    } else if (method === "notifications/message") {
      dropped += 1;
    }
    // Any other notification is dropped.
  };

  const onMessage = (event: MessageEvent) => {
    const frame = current();
    if (frame === null || event.source !== frame || event.origin !== "null") return;
    const data: unknown = event.data;
    const stop = stopsDrag(data);
    if (stop !== undefined) {
      handleDrag(stop, (data as { params?: unknown }).params);
      return;
    }
    // Every other message counts, before it is measured or parsed (review LOW-1, LOW-2).
    if (!messages.take()) return;
    if (roughlyTooLarge(data, BRIDGE_LIMITS.messageBytes)) return;
    const size = sizeOf(data);
    const request = parse(requestSchema, data);
    if (size === undefined || size > BRIDGE_LIMITS.messageBytes) {
      if (request) answer(request.id, failure(-32600, "The message is too large.", "too_large"));
      return;
    }
    if (request) {
      if (!requests.take()) {
        answer(request.id, failure(-32000, "Too many requests.", "rate_limited"));
        return;
      }
      void handleRequest(request.method, request.params).then(
        (reply) => answer(request.id, reply),
        () => answer(request.id, failure(-32603, "Internal error.")),
      );
      return;
    }
    const response = parse(responseSchema, data);
    if (response && !("method" in (data as object))) {
      // Any answer, even an error, means the app saw the request.
      pending.get(response.id)?.(true);
      return;
    }
    const notification = parse(notificationSchema, data);
    if (notification) handleNotification(notification.method, notification.params);
  };

  target.addEventListener("message", onMessage);
  return {
    notify: (method, params) => post({ method, params }),
    teardown: (timeoutMs) =>
      new Promise<boolean>((resolve) => {
        const id = `kaiju-${nextId++}`;
        const timer = setTimeout(() => settle(false), timeoutMs);
        function settle(ok: boolean) {
          clearTimeout(timer);
          pending.delete(id);
          resolve(ok);
        }
        pending.set(id, settle);
        post({ id, method: "ui/resource-teardown", params: {} });
      }),
    droppedLogs: () => dropped,
    detach: () => {
      if (detached) return;
      detached = true;
      if (dragging) {
        dragging = false;
        handlers.drag?.({ phase: "cancel" });
      }
      target.removeEventListener("message", onMessage);
      for (const settle of [...pending.values()]) settle(false);
    },
  };
}
