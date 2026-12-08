import { z } from "zod";
import { isOpenableLink, LINK_URL_MAX } from "./open-link";

/**
 * zod schemas for what an MCP App may send Kaiju's host bridge (KOBE-437, spec T4 and §7), after
 * the ext-apps specification (protocol 2026-01-26). Unknown fields are tolerated (forward
 * compatibility), but every field Kaiju reads is typed and bounded.
 */
export const PROTOCOL_VERSION = "2026-01-26";

const id = z.union([z.string().max(128), z.number().int()]);

/** A JSON-RPC 2.0 request (with an id) from the app. */
export const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id,
  method: z.string().min(1).max(128),
  params: z.unknown().optional(),
});

/** A JSON-RPC 2.0 notification (no id) from the app. */
export const notificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.string().min(1).max(128),
  params: z.unknown().optional(),
});

/** The app's answer to a request Kaiju sent (only `ui/resource-teardown`). */
export const responseSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id,
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});

/** MCP tool names (the upstream's grammar). */
const toolName = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/);

export const callToolParams = z.object({
  name: toolName,
  arguments: z.record(z.string(), z.unknown()).optional(),
});

export const listToolsParams = z.object({ cursor: z.string().max(1024).optional() }).optional();

export const initializeParams = z
  .object({
    protocolVersion: z.string().max(64).optional(),
    appInfo: z.object({ name: z.string().max(256) }).optional(),
  })
  .optional();

const contentBlock = z.object({ type: z.string().max(64) });

export const messageParams = z.object({
  role: z.literal("user"),
  content: z.array(contentBlock.loose()).max(64),
});

export const modelContextParams = z.object({
  content: z.array(contentBlock.loose()).max(64).optional(),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
});

/**
 * `ui/open-link` (KOBE-656): an absolute https URL without userinfo, at most 2048 characters;
 * `javascript:`, `data:`, `blob:`, `http:`, `file:` and relative URLs are invalid params.
 */
export const openLinkParams = z.object({
  url: z.string().max(LINK_URL_MAX).refine(isOpenableLink),
});

export const displayModeParams = z.object({ mode: z.enum(["inline", "fullscreen"]) });

const pixels = z.number().finite().nonnegative().max(100_000);
export const sizeChangedParams = z.object({
  width: pixels.optional(),
  height: pixels.optional(),
});

/**
 * Kaiju's host extension for pointer drags from an app frame (KOBE-553, DRAG-CONTRACT.md): the
 * pointer in the frame's viewport, CSS pixels, finite (it may be negative or beyond the frame).
 * The item is only checked to be a plain object here (its size by the bridge); the composer
 * validates it as it does a native drop.
 */
export const DRAG_METHODS = Object.freeze({
  start: "kaiju/notifications/drag-start",
  move: "kaiju/notifications/drag-move",
  end: "kaiju/notifications/drag-end",
  cancel: "kaiju/notifications/drag-cancel",
});
/**
 * The same four methods under their name before the rename (KOBE-829, spec rename-kaiju §11 A6),
 * still accepted so app servers built against them (Catalyst's Lakehouse Picker) keep dragging;
 * removed in a later release once they have switched. Each means exactly what its new name means.
 */
export const LEGACY_DRAG_METHODS = Object.freeze({
  start: "kobe/notifications/drag-start",
  move: "kobe/notifications/drag-move",
  end: "kobe/notifications/drag-end",
  cancel: "kobe/notifications/drag-cancel",
});
export type DragPhase = keyof typeof DRAG_METHODS;
/**
 * Exactly the eight method names above, each to its phase: no prefix match, so the set the
 * bridge takes is the four phases under either name and nothing else.
 */
const DRAG_PHASES: ReadonlyMap<string, DragPhase> = new Map(
  [DRAG_METHODS, LEGACY_DRAG_METHODS].flatMap((names) =>
    (Object.keys(names) as DragPhase[]).map((phase) => [names[phase], phase] as const),
  ),
);
/** The drag phase a notification method names under either name, else undefined. */
export const dragPhaseOf = (method: string): DragPhase | undefined => DRAG_PHASES.get(method);
const coordinate = z.number().finite();
const plainObject = z.custom<Record<string, unknown>>(
  (v) =>
    typeof v === "object" &&
    v !== null &&
    !Array.isArray(v) &&
    (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null),
);
export const dragPointParams = z.object({ x: coordinate, y: coordinate });
export const dragStartParams = dragPointParams.extend({ item: plainObject });
export const dragCancelParams = z.object({}).optional();

export type CallToolParams = z.infer<typeof callToolParams>;
export type ModelContext = z.infer<typeof modelContextParams>;
export type DisplayMode = z.infer<typeof displayModeParams>["mode"];
export type SizeChanged = z.infer<typeof sizeChangedParams>;
