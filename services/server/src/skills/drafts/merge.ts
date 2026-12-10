import type { Manifest } from "./revisions.js";

/**
 * How an agent's save from its workspace folder lands on the draft (KOBE-961, SB-8/SB-10): the
 * draft stays the one source of truth, so a save is merged per file against what the agent's
 * previous save pushed (`base`), instead of replacing the draft or starting a second one.
 *
 * - A file the agent did not change since its last save keeps the draft's content (a member's
 *   edit of it stays, and so does a member's new or deleted file).
 * - A file only the agent changed takes the agent's content (or goes, if the agent deleted it).
 * - A file both changed, differently, keeps the member's content; it is listed in `kept`.
 *
 * Without a base (the draft was saved before this rule, or never by the agent) the agent's files
 * are taken as they are: the draft's revisions keep what was there, for Undo.
 */
export interface AgentMerge {
  /** Paths to write with the agent's content. */
  readonly take: readonly string[];
  /** Paths to delete. */
  readonly drop: readonly string[];
  /** Paths both changed, where the member's content stayed. */
  readonly kept: readonly string[];
}

export function mergeAgentSave(
  base: Manifest | null,
  current: Manifest,
  theirs: Manifest,
): AgentMerge {
  const take: string[] = [];
  const drop: string[] = [];
  const kept: string[] = [];
  const paths = new Set([...current.keys(), ...theirs.keys(), ...(base?.keys() ?? [])]);
  for (const path of [...paths].sort()) {
    const c = current.get(path);
    const t = theirs.get(path);
    if (c === t) continue;
    const b = base ? base.get(path) : c;
    if (base && t === b) continue; // only the member changed it
    if (base && c !== b) {
      kept.push(path); // both changed it
      continue;
    }
    if (t === undefined) drop.push(path);
    else take.push(path);
  }
  return { take, drop, kept };
}
