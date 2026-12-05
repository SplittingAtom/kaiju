import { SMART_STARTER_MIN_MEMBERS } from "@kaiju/db";
import { topicTerms } from "./topics.js";

/**
 * The privacy screen of generated starters (KOBE-894, spec docs/specs/smart-starters.md §4 rule
 * 2: never verbatim). The model is told to write generic starters, but its reply is never
 * trusted: every label and prompt passes this screen against every source title the refresh read
 * and every Workspace member's name, and a starter that fails it is dropped. It refuses:
 *
 * - a number of any kind (digits in any script), a link or domain, an `@` (address or handle);
 * - an identifier: `snake_case`, `camelCase`, a path, a file name, code marks, brackets;
 * - quotation marks (a quotation is someone's wording);
 * - a word of a member's name or e-mail address (whole word, any case);
 * - a proper noun taken from a source title (a capitalised word inside an otherwise lower-case
 *   title: a customer, a colleague, a place), and any capitalised word inside the starter's own
 *   sentence other than a short list of generic acronyms;
 * - member wording: a run of {@link VERBATIM_WORDS} words in a row shared with any source, or a
 *   whole three-word source title;
 * - look-alike text: anything NFKC normalisation changes (full-width letters, ligatures), format
 *   or invisible characters, and letters of more than one script in one text (a Cyrillic "а" in
 *   a Latin word);
 * - a rare word: every content word must be either absent from all source titles (generic
 *   vocabulary the model added) or used in titles of at least {@link SMART_STARTER_MIN_MEMBERS}
 *   distinct members, so a word only one or two members used (a customer, a person, a project
 *   code), whatever its case or place in the sentence, never appears.
 */

/** A run of this many words shared with any source title is member wording. */
export const VERBATIM_WORDS = 4;
/** Source titles of exactly this many words count as copied when they appear whole. */
const WHOLE_TITLE_WORDS = 3;
/** Name parts shorter than this are too common to refuse (and would refuse every sentence). */
const NAME_PART_MIN = 3;

/** Generic acronyms a starter may use in capitals. */
const ACRONYMS = new Set([
  "I",
  "AI",
  "API",
  "APIs",
  "CSV",
  "CSS",
  "FAQ",
  "HTML",
  "HTTP",
  "JSON",
  "KPI",
  "KPIs",
  "PDF",
  "PDFs",
  "SQL",
  "URL",
  "XML",
  "YAML",
]);

export type PrivacyRejectReason =
  | "confusable"
  | "number"
  | "link"
  | "address"
  | "identifier"
  | "quote"
  | "name"
  | "proper_noun"
  | "capitalised"
  | "verbatim"
  | "rare_word";

export interface PrivacyMember {
  readonly name: string;
  readonly email: string;
}

/** A source title and the member whose conversation it names. */
export interface PrivacySource {
  readonly userId: string;
  readonly text: string;
}

export interface PrivacyContext {
  /** Content terms of the sources (stemmed as topics are), with how many members used each. */
  readonly termMembers: ReadonlyMap<string, number>;
  readonly shingles: ReadonlySet<string>;
  readonly wholeTitles: ReadonlySet<string>;
  readonly names: ReadonlySet<string>;
  readonly properNouns: ReadonlySet<string>;
}

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 0);

function grams(list: readonly string[], n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i + n <= list.length; i += 1) out.push(list.slice(i, i + n).join(" "));
  return out;
}

const CAPITALISED = /^\p{Lu}/u;

/** Capitalised words after the first of a title written mostly in lower case. */
function properNounsOf(title: string): string[] {
  const tokens = title.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0);
  const rest = tokens.slice(1);
  const caps = rest.filter((w) => CAPITALISED.test(w));
  // A Title Case title tells nothing: every word is capitalised.
  if (rest.length === 0 || caps.length * 2 > rest.length) return [];
  return caps.filter((w) => !ACRONYMS.has(w)).map((w) => w.toLowerCase());
}

/** What a refresh screens its starters against: its source titles and the Workspace's members. */
export function privacyContext(
  sources: readonly PrivacySource[],
  members: readonly PrivacyMember[],
): PrivacyContext {
  const shingles = new Set<string>();
  const wholeTitles = new Set<string>();
  const properNouns = new Set<string>();
  const termUsers = new Map<string, Set<string>>();
  for (const { userId, text } of sources) {
    const source = text.normalize("NFKC");
    for (const term of topicTerms(source)) {
      const users = termUsers.get(term) ?? new Set<string>();
      users.add(userId);
      termUsers.set(term, users);
    }
    const list = words(source);
    for (const g of grams(list, VERBATIM_WORDS)) shingles.add(g);
    if (list.length === WHOLE_TITLE_WORDS) wholeTitles.add(list.join(" "));
    for (const p of properNounsOf(source)) properNouns.add(p);
  }
  const names = new Set<string>();
  for (const m of members) {
    const local = m.email.split("@")[0] ?? "";
    for (const part of [...words(m.name), ...words(local)]) {
      if (part.length >= NAME_PART_MIN) names.add(part);
    }
  }
  const termMembers = new Map([...termUsers].map(([t, users]) => [t, users.size]));
  return { termMembers, shingles, wholeTitles, names, properNouns };
}

const NUMBER = /\p{N}/u;
const SCHEME = /[a-z][a-z0-9+.-]*:\/\/|\bwww\./iu;
const DOMAIN = /[\p{L}\p{N}-]+\.(?:com|org|net|io|dev|app|ai|co|uk|de|fr|edu|gov|info|biz)\b/iu;
const ADDRESS = /@/u;
const IDENTIFIER =
  /[_/\\`{}[\]<>|#$%^~=*]|\p{Ll}\p{Lu}|\p{L}\.\p{L}|::|->|\.(?:[a-z]{2,5})\b(?=\s|$|[,;:!?)])/u;
const QUOTE = /["“”„«»‹›]/u;

/** Format and invisible characters (zero-width joiners, bidi controls, soft hyphens). */
const INVISIBLE = /[\p{Cf}\p{Co}\p{Cn}\u00ad\u115f\u1160\u3164\uffa0]|\u034f/u;
const SCRIPTS: readonly [string, RegExp][] = [
  ["latin", /\p{Script=Latin}/u],
  ["cyrillic", /\p{Script=Cyrillic}/u],
  ["greek", /\p{Script=Greek}/u],
  ["armenian", /\p{Script=Armenian}/u],
  ["georgian", /\p{Script=Georgian}/u],
  ["cherokee", /\p{Script=Cherokee}/u],
  ["cjk", /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["hangul", /\p{Script=Hangul}/u],
  ["arabic", /\p{Script=Arabic}/u],
  ["hebrew", /\p{Script=Hebrew}/u],
  ["devanagari", /\p{Script=Devanagari}/u],
  ["thai", /\p{Script=Thai}/u],
];

/** Look-alike text: changed by NFKC, invisible characters, or letters of two scripts. */
function confusable(text: string): boolean {
  if (text.normalize("NFKC") !== text || INVISIBLE.test(text)) return true;
  const seen = new Set<string>();
  for (const ch of text) {
    if (!/\p{L}/u.test(ch)) continue;
    const script = SCRIPTS.find(([, re]) => re.test(ch))?.[0] ?? "other";
    seen.add(script);
    if (seen.size > 1) return true;
  }
  return false;
}

function screenShape(text: string): PrivacyRejectReason | undefined {
  if (confusable(text)) return "confusable";
  if (NUMBER.test(text)) return "number";
  if (SCHEME.test(text) || DOMAIN.test(text)) return "link";
  if (ADDRESS.test(text)) return "address";
  if (IDENTIFIER.test(text)) return "identifier";
  if (QUOTE.test(text)) return "quote";
  return undefined;
}

function screenCapitals(text: string): boolean {
  const sentences = text.split(/[.!?]+\s+|\n+/u);
  for (const sentence of sentences) {
    const tokens = sentence.split(/[^\p{L}\p{N}']+/u).filter((w) => w.length > 0);
    for (const w of tokens.slice(1)) {
      if (CAPITALISED.test(w) && !ACRONYMS.has(w)) return true;
    }
  }
  return false;
}

/** Why the text may not become a starter, or undefined when it may. */
export function privacyReject(text: string, ctx: PrivacyContext): PrivacyRejectReason | undefined {
  const shape = screenShape(text);
  if (shape) return shape;
  const list = words(text);
  if (list.some((w) => ctx.names.has(w))) return "name";
  if (list.some((w) => ctx.properNouns.has(w))) return "proper_noun";
  if (screenCapitals(text)) return "capitalised";
  if (grams(list, VERBATIM_WORDS).some((g) => ctx.shingles.has(g))) return "verbatim";
  if (grams(list, WHOLE_TITLE_WORDS).some((g) => ctx.wholeTitles.has(g))) return "verbatim";
  const rare = topicTerms(text).some((t) => {
    const used = ctx.termMembers.get(t);
    return used !== undefined && used < SMART_STARTER_MIN_MEMBERS;
  });
  if (rare) return "rare_word";
  return undefined;
}
