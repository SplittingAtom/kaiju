/**
 * Text shown exactly as stored. Characters that make shown text differ from the bytes become
 * visible `\uXXXX` (past U+FFFF `\u{XXXXX}`) escapes, so a reviewer sees what will be stored
 * (KOBE-157/158): controls, format characters such as bidi overrides and zero-width ones, line and
 * paragraph separators, surrogates, private-use and unusual spaces, and everything else a font shows
 * as nothing or as a blank (KOBE-1211): variation selectors, which can carry a whole hidden text,
 * Hangul and Khmer fillers, the Braille and Ogham blanks.
 */
const INVISIBLE =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u00a0\u1680\u2000-\u200a\u202f\u205f\u2800\u3000]/u;

/**
 * Parts of an ordinary emoji, left alone: one U+FE0F directly after it (or in a keycap like 1️⃣), and
 * one joiner between two emoji. Any other, or a second one, is escaped.
 */
const EMOJI_PART =
  /(?<=\p{Extended_Pictographic})\ufe0f|(?<=[0-9#*])\ufe0f(?=\u20e3)|(?<=\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?)\u200d(?=\p{Extended_Pictographic})/u;

const PARTS = new RegExp(`(${EMOJI_PART.source})|${INVISIBLE.source}`, "gu");

function escaped(ch: string): string {
  const hex = (ch.codePointAt(0) ?? 0).toString(16);
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}

/** For names and other one-line text: line breaks are escaped too. */
export const visibleLine = (text: string): string => visible(text, /(?!)/);

/** `text` with every invisible or reordering character as a visible escape. */
export function visible(text: string, keep: RegExp = /\n/): string {
  return text.replace(PARTS, (ch, emojiPart: string | undefined) =>
    emojiPart !== undefined || keep.test(ch) ? ch : escaped(ch),
  );
}
