import { utf8ByteLength } from "../common.js";

/**
 * Untrusted framing of saved memory as the "What Kaiju knows" block draws it (KOBE-383; moved
 * here from the sandbox by KOBE-956 so the Memory Workbench preview renders with the same code).
 * Browser-safe (no Node globals). The Pi extension kaiju-tools keeps its own dependency-free copy
 * (`services/sandbox-agent/src/kaiju-tools/memory-fence.ts`); a sandbox-agent test pins that both
 * give the same output.
 */
export const MARKER_BEGIN = "<<<BEGIN UNTRUSTED MEMORY";
export const MARKER_END = "<<<END UNTRUSTED MEMORY";

export const beginMarker = (nonce: string): string => `${MARKER_BEGIN} ${nonce}>>>`;
export const endMarker = (nonce: string): string => `${MARKER_END} ${nonce}>>>`;

// Invisible or direction-changing characters: format characters (zero-width, bidi, BOM, the Unicode
// tag block U+E0000-E007F), variation selectors, and the C0/C1 controls except LF and TAB.
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\p{Cf}︀-️\u{E0100}-\u{E01EF}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;
const LINE_BREAKS = /\r\n?|\u2028|\u2029|\u0085/g;

/** What may be stored: nothing invisible, so the approval card shows what will be saved. */
export function sanitizeForStorage(value: string): string {
  return value.replace(LINE_BREAKS, "\n").replace(HIDDEN, "");
}

/**
 * Text that cannot forge a fence or extra structure: NFKC (fullwidth and similar forms fold to
 * ASCII), nothing invisible, LF and TAB only, and no `<<<`.
 */
export function sanitizeUntrusted(value: string): string {
  const folded = sanitizeForStorage(value).normalize("NFKC");
  // Folding can itself produce a format character: strip again, then break up any `<<<`.
  return folded.replace(HIDDEN, "").replace(/<{3,}/g, (run) => run.split("").join(" "));
}

export const oneLine = (value: string): string =>
  sanitizeUntrusted(value).replace(/\s+/g, " ").trim();

/** At most `maxBytes` of UTF-8, never cutting a character in half. */
export function capBytes(value: string, maxBytes: number): { text: string; cut: boolean } {
  if (utf8ByteLength(value) <= maxBytes) return { text: value, cut: false };
  const bytes = new TextEncoder().encode(value).subarray(0, Math.max(0, maxBytes));
  const text = new TextDecoder().decode(bytes);
  return { text: text.replace(/�+$/u, ""), cut: true };
}

/**
 * A fenced list (KOBE-383, "What Kaiju knows"): a label line, then one line per entry, each
 * sanitised to a single line so an entry can neither close the fence nor fake another entry.
 */
export function untrustedLinesBlock(
  nonce: string,
  label: string,
  lines: readonly string[],
): string {
  return [beginMarker(nonce), oneLine(label), ...lines.map(oneLine), endMarker(nonce)].join("\n");
}
