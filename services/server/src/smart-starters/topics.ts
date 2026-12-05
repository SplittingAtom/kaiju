import { SMART_STARTER_MIN_MEMBERS } from "@kaiju/db";

/**
 * Topic clustering for Smart Starters (KOBE-894, spec docs/specs/smart-starters.md SS1). The
 * sources are conversation titles (the summary Kaiju already keeps of each conversation: the
 * auto-title a model wrote, or the owner's own), one per conversation, with the member who owns
 * it. Titles are folded into content terms (stop words, numbers and short words dropped,
 * inflections and British/American spelling folded) and grouped greedily: a title joins a topic
 * when it shares at least two terms (or all of a one-term title) and most of the shorter title's
 * terms with the topic's seed. Only topics {@link SMART_STARTER_MIN_MEMBERS} or more distinct
 * members asked about are kept. Lexical on purpose: deterministic, free, and needs no embedding
 * call per conversation (v1.3 embeds memory statements, not conversation topics).
 */

export interface TopicSource {
  readonly userId: string;
  /** The conversation's title. */
  readonly text: string;
}

export interface Topic {
  readonly memberCount: number;
  readonly threadCount: number;
  /** Titles shown to the model, at most one per member first, each cut to the sample length. */
  readonly samples: readonly string[];
}

export interface ClusterOptions {
  readonly minMembers?: number;
  /** Topics kept per refresh (the per-run cap on what the model reads). */
  readonly maxTopics?: number;
  readonly maxSamples?: number;
}

export const SMART_STARTER_MAX_TOPICS = 8;
export const SMART_STARTER_MAX_SAMPLES = 5;
export const SMART_STARTER_SAMPLE_CHARS = 120;
/** Share of the shorter term set that must overlap for a title to join a topic. */
const OVERLAP = 0.6;

const STOP = new Set(
  (
    "a an the and or but of for to in on at by with from about into onto over under as is are was " +
    "were be been being it its this that these those there here my our your their his her me we " +
    "you they them us i can could would should will shall may might must do does did done make " +
    "made get got give show tell need want please help how what why when where which who whom " +
    "whose some any all each every more most other new using use via per vs than then so just " +
    "also very really thing things stuff something anything hey hi hello thanks thank"
  ).split(" "),
);

const SUFFIXES = [
  "isations",
  "isation",
  "ations",
  "ation",
  "ising",
  "ings",
  "ing",
  "ises",
  "ised",
  "ise",
  "ies",
  "ied",
  "ly",
  "ed",
  "s",
  "y",
];

function stem(word: string): string {
  // American and British spelling fold together before the suffixes come off.
  let w = word.replace(/z/gu, "s");
  for (const suffix of SUFFIXES) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3) {
      w = w.slice(0, -suffix.length);
      break;
    }
  }
  return w.slice(0, 6);
}

/** The title's content terms, sorted and unique. */
export function topicTerms(text: string): string[] {
  const terms = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    if (raw.length < 3 || STOP.has(raw) || /\p{N}/u.test(raw)) continue;
    terms.add(stem(raw));
  }
  return [...terms].sort();
}

interface Cluster {
  readonly seed: ReadonlySet<string>;
  readonly members: Set<string>;
  readonly items: { readonly userId: string; readonly text: string }[];
}

function joins(seed: ReadonlySet<string>, terms: readonly string[]): boolean {
  let shared = 0;
  for (const t of terms) if (seed.has(t)) shared += 1;
  const smaller = Math.min(seed.size, terms.length);
  return shared >= Math.min(2, smaller) && shared / smaller >= OVERLAP;
}

const cut = (text: string): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= SMART_STARTER_SAMPLE_CHARS
    ? flat
    : flat.slice(0, SMART_STARTER_SAMPLE_CHARS).trimEnd();
};

function samplesOf(cluster: Cluster, max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  // One title per member first, then the rest, so no single member's wording dominates.
  for (const item of cluster.items) {
    if (out.length >= max) break;
    if (seen.has(item.userId)) continue;
    seen.add(item.userId);
    out.push(cut(item.text));
  }
  return out;
}

/** Groups the titles into topics; keeps those enough distinct members asked about, best first. */
export function clusterTopics(
  sources: readonly TopicSource[],
  options: ClusterOptions = {},
): Topic[] {
  const minMembers = options.minMembers ?? SMART_STARTER_MIN_MEMBERS;
  const maxTopics = options.maxTopics ?? SMART_STARTER_MAX_TOPICS;
  const maxSamples = options.maxSamples ?? SMART_STARTER_MAX_SAMPLES;
  const prepared = sources
    .map((s) => ({ ...s, terms: topicTerms(s.text) }))
    .filter((s) => s.terms.length > 0)
    // Short (general) titles seed topics first; a stable order makes the result deterministic.
    .sort(
      (a, b) =>
        a.terms.length - b.terms.length ||
        a.terms.join(" ").localeCompare(b.terms.join(" ")) ||
        a.text.localeCompare(b.text) ||
        a.userId.localeCompare(b.userId),
    );
  const clusters: Cluster[] = [];
  for (const s of prepared) {
    const home = clusters.find((c) => joins(c.seed, s.terms));
    const item = { userId: s.userId, text: s.text };
    if (home) {
      home.members.add(s.userId);
      home.items.push(item);
    } else {
      clusters.push({ seed: new Set(s.terms), members: new Set([s.userId]), items: [item] });
    }
  }
  return clusters
    .filter((c) => c.members.size >= minMembers)
    .sort(
      (a, b) =>
        b.members.size - a.members.size ||
        b.items.length - a.items.length ||
        [...a.seed].join(" ").localeCompare([...b.seed].join(" ")),
    )
    .slice(0, maxTopics)
    .map((c) => ({
      memberCount: c.members.size,
      threadCount: c.items.length,
      samples: samplesOf(c, maxSamples),
    }));
}
