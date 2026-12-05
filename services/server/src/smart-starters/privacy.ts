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
 *   whole three-word source title.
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
  | "number"
  | "link"
  | "address"
  | "identifier"
  | "quote"
  | "name"
  | "proper_noun"
  | "capitalised"
  | "verbatim";

export interface PrivacyMember {
  readonly name: string;
  readonly email: string;
}

export interface PrivacyContext {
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
  sources: readonly string[],
  members: readonly PrivacyMember[],
): PrivacyContext {
  const shingles = new Set<string>();
  const wholeTitles = new Set<string>();
  const properNouns = new Set<string>();
  for (const source of sources) {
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
  return { shingles, wholeTitles, names, properNouns };
}

const NUMBER = /\p{N}/u;
const SCHEME = /[a-z][a-z0-9+.-]*:\/\/|\bwww\./iu;
const DOMAIN = /[\p{L}\p{N}-]+\.(?:com|org|net|io|dev|app|ai|co|uk|de|fr|edu|gov|info|biz)\b/iu;
const ADDRESS = /@/u;
const IDENTIFIER =
  /[_/\\`{}[\]<>|#$%^~=*]|\p{Ll}\p{Lu}|\p{L}\.\p{L}|::|->|\.(?:[a-z]{2,5})\b(?=\s|$|[,;:!?)])/u;
const QUOTE = /["“”„«»‹›]/u;

function screenShape(text: string): PrivacyRejectReason | undefined {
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
  return undefined;
}
