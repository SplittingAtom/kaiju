import {
  previewFrameMessageSchema,
  type PreviewError,
  type PreviewFrameMessage,
  type PreviewPick,
} from "@kaiju/protocol";
import { MESSAGE_TEXT_MAX } from "../apps/host-bridge";

/**
 * The host side of a rendered HTML page's preview tools (KOBE-880, html-iteration HI12): width
 * presets and zoom, the page's script errors, and element picks. The page's bridge script
 * (`PREVIEW_BRIDGE` in `@kaiju/protocol`) posts them; everything it sends is untrusted page
 * content, shown only as text.
 */

export type PreviewWidth = "phone" | "tablet" | "desktop";

export const PREVIEW_WIDTHS: readonly {
  readonly id: PreviewWidth;
  readonly label: string;
  readonly px?: number;
}[] = [
  { id: "phone", label: "Phone", px: 390 },
  { id: "tablet", label: "Tablet", px: 820 },
  { id: "desktop", label: "Desktop" },
];

/** The frame's width in CSS pixels; undefined is the full width of the tab. */
export function widthOf(width: PreviewWidth): number | undefined {
  return PREVIEW_WIDTHS.find((w) => w.id === width)?.px;
}

export const ZOOM_LEVELS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5];

/**
 * A message from the preview frame, or undefined: only from that frame's own window (`source`),
 * from an opaque origin (the frame is sandboxed without `allow-same-origin`), and only in one of
 * the bridge's strict shapes.
 */
export function frameMessageOf(
  event: MessageEvent,
  frame: Window | null | undefined,
): PreviewFrameMessage | undefined {
  if (!frame || event.source !== frame || event.origin !== "null") return undefined;
  const parsed = previewFrameMessageSchema.safeParse(event.data);
  return parsed.success ? parsed.data : undefined;
}

/** Invisible and bidi characters could make page text read differently; whitespace folds. */
function plain(text: string): string {
  return (
    text
      .replace(/[\p{Cf}]/gu, "")
      .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
      .replace(/\s+/g, " ")
      // Never reads as the app-context block the server treats specially.
      .replace(/<(\/?)app-context/gi, "\u2039$1app-context")
      .trim()
  );
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Comments blanked out (newlines kept), so tags inside them are not counted. */
function withoutComments(source: string): string {
  return source.replace(/<!--[\s\S]*?(?:-->|$)/g, (c) => c.replace(/[^\n]/g, " "));
}

/**
 * The line of the file where the picked element starts, when it can be told: its n-th start tag
 * of that name in the file (the page's scripts can add elements, so an element whose id does not
 * match the tag found has no line). Script elements never have one (the frame adds its own).
 */
export function sourceLineOf(source: string | undefined, pick: PreviewPick): number | undefined {
  if (source === undefined || pick.element === "script") return undefined;
  const text = withoutComments(source);
  const start = new RegExp(`<${escapeRegExp(pick.element)}(?=[\\s/>])[^>]*>?`, "gi");
  let match: RegExpExecArray | null = null;
  for (let i = 0; i <= pick.index; i++) {
    match = start.exec(text);
    if (match === null) return undefined;
  }
  if (match === null) return undefined;
  if (pick.id !== undefined) {
    const id = new RegExp(`\\bid\\s*=\\s*["']?${escapeRegExp(pick.id)}(?:["'\\s/>]|$)`, "i");
    if (!id.test(match[0])) return undefined;
  }
  return text.slice(0, match.index).split("\n").length;
}

/** The chip's words: `<tag> "text" (selector) in file, line N`. */
export function describePick(pick: PreviewPick, file: string, line: number | undefined): string {
  const text = plain(pick.text);
  return (
    [
      `<${pick.element}>`,
      text === "" ? undefined : `"${text}"`,
      `(${plain(pick.selector)})`,
      `in ${file}${line === undefined ? "" : `, line ${line}`}`,
    ]
      .filter((p) => p !== undefined)
      .join(" ")
      // The chip goes out as `[Picked in the page: …]`: page text never closes it or fakes another.
      .replace(/\[/g, "\uFF3B")
      .replace(/\]/g, "\uFF3D")
  );
}

const bytes = (s: string) => new TextEncoder().encode(s).length;

/**
 * The page's errors as text for the composer (Send to agent), within the composer's insert limit;
 * the ones that do not fit are counted.
 */
export function errorsForAgent(file: string, errors: readonly PreviewError[]): string {
  const head = `Script errors in ${file}:`;
  const lines = errors.map(
    (e) => `- ${plain(e.message)}${e.line === undefined ? "" : ` (line ${e.line})`}`,
  );
  let text = head;
  for (let i = 0; i < lines.length; i++) {
    const next = `${text}\n${lines[i]}`;
    const left = lines.length - i - 1;
    const room = left > 0 ? bytes(`\n(${left} more not shown)`) : 0;
    if (bytes(next) + room > MESSAGE_TEXT_MAX) {
      return `${text}\n(${lines.length - i} more not shown)`;
    }
    text = next;
  }
  return text;
}
