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

/**
 * The scripts whose words are written with joiners (U+200C, U+200D): one between two letters of the
 * same script is ordinary spelling, as in Persian or Hindi, and left alone (KOBE-1214). Marks of
 * the script, such as vowel signs and the virama, may stand between a letter and the joiner.
 */
const JOINER_SCRIPTS = [
  "Arabic",
  "Syriac",
  "Devanagari",
  "Bengali",
  "Gurmukhi",
  "Gujarati",
  "Oriya",
  "Tamil",
  "Telugu",
  "Kannada",
  "Malayalam",
  "Sinhala",
];
const WORD_JOINER = JOINER_SCRIPTS.map((script) => {
  const sc = `\\p{Script_Extensions=${script}}`;
  const letter = `(?=\\p{L})${sc}`;
  const marks = `(?:(?=\\p{M})${sc})*`;
  return `(?<=${letter}${marks})[\\u200c\\u200d](?=${marks}${letter})`;
}).join("|");

const PARTS = new RegExp(`(${EMOJI_PART.source}|${WORD_JOINER})|${INVISIBLE.source}`, "gu");

function escaped(ch: string): string {
  const hex = (ch.codePointAt(0) ?? 0).toString(16);
  return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
}

/** For names and other one-line text: line breaks are escaped too. */
export const visibleLine = (text: string): string => visible(text, /(?!)/);

/** `text` with every invisible or reordering character as a visible escape. */
export function visible(text: string, keep: RegExp = /\n/): string {
  return text.replace(PARTS, (ch, ordinary: string | undefined) =>
    ordinary !== undefined || keep.test(ch) ? ch : escaped(ch),
  );
}
