/**
 * Names, descriptions and messages other people read (KOBE-1214, Shared Folders SE2): characters that
 * hide text or make it display as another are refused in new ones, as in workspace paths
 * (`workspace-paths.ts`): control characters, line and paragraph separators, direction controls and
 * the BOM. Stored text is never checked, so what is there from before stays readable; the web app
 * shows such characters as escapes.
 */
const SPOOFING = "\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069\\u200e\\u200f\\u061c\\ufeff";
const LINE = new RegExp(`[\\u0000-\\u001f\\u007f-\\u009f${SPOOFING}]`, "u");
/** A text may have line breaks and tabs. */
const TEXT = new RegExp(
  `[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f${SPOOFING}]`,
  "gu",
);

export const isPlainLine = (s: string): boolean => !LINE.test(s);
export const isPlainText = (s: string): boolean => s.search(TEXT) === -1;
/** `s` without the characters a new text may not have. */
export const toPlainText = (s: string): string => s.replace(TEXT, "");

export const PLAIN_LINE_MESSAGE = "one line, without control or direction characters";
export const PLAIN_TEXT_MESSAGE = "no control or direction characters";
