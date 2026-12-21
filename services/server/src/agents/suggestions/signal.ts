/**
 * The agent suggestion signal (KOBE-1036, spec docs/specs/agent-builder.md 5.13 and choice 11,
 * AB-17): a **repeated setup** in the member's own memories. Pure and deterministic: no model
 * call, no text patterns beyond whole-name matching.
 *
 * A repeated setup is a group of the member's own active `preference` or `convention` memories in
 * one Workspace that
 *
 * - share a tag fingerprint (the same tag set, case and order ignored; untagged memories never
 *   group),
 * - each name the same skill, connector or tool (a whole-word match of a name the member can use in
 *   this Workspace),
 * - number at least {@link SUGGESTION_MIN_ITEMS}, saved in at least
 *   {@link SUGGESTION_MIN_CONVERSATIONS} different conversations,
 * - and are not already covered by an agent the member owns (one whose definition names it).
 *
 * The offer shows only the name (a skill, connector or tool name the member already sees), never
 * a memory's statement or tags.
 */

export const SUGGESTION_MIN_ITEMS = 3;
export const SUGGESTION_MIN_CONVERSATIONS = 2;
/** Names shorter than this match too much ordinary text. */
export const SUGGESTION_MIN_NAME_LENGTH = 3;

export type SuggestionTopicKind = "skill" | "connector" | "tool";

/** One of the member's own memories, as the check reads it. */
export interface SuggestionItem {
  readonly id: string;
  readonly kind: string;
  readonly tags: readonly string[];
  readonly statement: string;
  /** The conversation it was first saved from; null when saved in My memory or an import. */
  readonly threadId: string | null;
}

/** A name the member can use in this Workspace. */
export interface SuggestionName {
  readonly name: string;
  readonly kind: SuggestionTopicKind;
}

/** What an agent the member owns already names (its draft definition). */
export interface OwnedAgentSetup {
  readonly skills: readonly string[];
  readonly connectors: readonly string[];
  /** `tools.allow` entries (exact names and globs). */
  readonly tools: readonly string[];
}

export interface RepeatedSetup {
  readonly topic: string;
  readonly topicKind: SuggestionTopicKind;
  /** The member's own memories behind it (ids only). */
  readonly itemIds: readonly string[];
  readonly conversations: number;
}

const SIGNAL_KINDS: ReadonlySet<string> = new Set(["preference", "convention"]);

/** The tag fingerprint: the sorted, lower-cased, de-duplicated tags; null for no tags. */
export function tagFingerprint(tags: readonly string[]): string | null {
  const list = [...new Set(tags.map((t) => t.trim().toLowerCase()).filter((t) => t !== ""))];
  return list.length === 0 ? null : JSON.stringify(list.sort());
}

/** Pi treats `-` and `_` alike in names; so does the match. */
const canonical = (name: string) => name.toLowerCase().replace(/-/g, "_");

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether `text` names `name` as a whole word (case, `-` and `_` ignored). */
export function namesIt(text: string, name: string): boolean {
  if (name.length < SUGGESTION_MIN_NAME_LENGTH) return false;
  const pattern = escape(canonical(name));
  return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${pattern}(?:$|[^\\p{L}\\p{N}_])`, "u").test(
    canonical(text),
  );
}

/** Whether an agent the member owns already names this skill, connector or tool. */
export function covered(name: SuggestionName, agents: readonly OwnedAgentSetup[]): boolean {
  const want = canonical(name.name);
  const same = (s: string) => canonical(s) === want;
  return agents.some((a) => {
    if (name.kind === "skill") return a.skills.some(same);
    if (name.kind === "connector")
      return (
        a.connectors.some((c) => c === "*" || same(c)) ||
        a.tools.some((t) => canonical(t).includes(`__${want}__`))
      );
    return a.tools.some((t) => same(t) || canonical(t).endsWith(`__${want}`));
  });
}

/**
 * The strongest repeated setup, or null. Ties go to more memories, then more conversations, then
 * the name (so the result is stable).
 */
export function findRepeatedSetup(
  items: readonly SuggestionItem[],
  names: readonly SuggestionName[],
  agents: readonly OwnedAgentSetup[],
): RepeatedSetup | null {
  const usable = dedupeNames(names).filter(
    (n) => n.name.length >= SUGGESTION_MIN_NAME_LENGTH && !covered(n, agents),
  );
  const groups = new Map<string, { name: SuggestionName; items: SuggestionItem[] }>();
  for (const item of items) {
    if (!SIGNAL_KINDS.has(item.kind)) continue;
    const fingerprint = tagFingerprint(item.tags);
    if (fingerprint === null) continue;
    for (const name of usable) {
      if (!namesIt(item.statement, name.name)) continue;
      const key = `${fingerprint}\n${name.kind}:${canonical(name.name)}`;
      const group = groups.get(key) ?? { name, items: [] };
      group.items.push(item);
      groups.set(key, group);
    }
  }
  let best: RepeatedSetup | null = null;
  for (const { name, items: group } of groups.values()) {
    const threads = new Set(group.map((i) => i.threadId).filter((t) => t !== null));
    if (group.length < SUGGESTION_MIN_ITEMS || threads.size < SUGGESTION_MIN_CONVERSATIONS)
      continue;
    const found: RepeatedSetup = {
      topic: name.name,
      topicKind: name.kind,
      itemIds: group.map((i) => i.id),
      conversations: threads.size,
    };
    if (best === null || stronger(found, best)) best = found;
  }
  return best;
}

function stronger(a: RepeatedSetup, b: RepeatedSetup): boolean {
  if (a.itemIds.length !== b.itemIds.length) return a.itemIds.length > b.itemIds.length;
  if (a.conversations !== b.conversations) return a.conversations > b.conversations;
  return a.topic < b.topic;
}

/** One entry per kind and name (a skill and a connector may share a name: both kept). */
function dedupeNames(names: readonly SuggestionName[]): SuggestionName[] {
  const seen = new Set<string>();
  return names.filter((n) => {
    const key = `${n.kind}:${canonical(n.name)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The one-line offer (5.13): the name only, never memory text. */
export const offerText = (topic: string): string =>
  `You set up ${topic} the same way often. Build an agent for it?`;
