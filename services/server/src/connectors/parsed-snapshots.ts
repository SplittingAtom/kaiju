import { parseToolsSnapshot, type PinnedTool } from "@kaiju/db";

/**
 * KOBE-1153: parsed connector tools snapshots, kept per process. Parsing one runs every tool
 * through the pinned-tool schema (fail closed, `parseToolsSnapshot`); a run start did it for every
 * team connector on every send (~10–20 ms for a team with five connectors on the test install).
 *
 * Content addressed: an entry is keyed by the connector and the SHA-256 of its stored snapshot,
 * which the caller reads in the same statement as everything else about the connector. A changed
 * snapshot (pin, drift, re-approval) has another hash, so a parse is only ever served for the
 * exact content it was made from; nothing here can be stale. One entry per connector: a new hash
 * replaces the old one.
 */
export interface ParsedSnapshots {
  /** The parsed tools of `connectorId`'s snapshot with this hash; `raw` is read only on a miss. */
  get(connectorId: string, sha256: string, raw: () => unknown): readonly PinnedTool[];
  has(connectorId: string, sha256: string): boolean;
  /** Each cached connector with the hash of the snapshot it holds the parse of. */
  known(): [string, string][];
}

export function createParsedSnapshots(max: number): ParsedSnapshots {
  // A Map iterates in insertion order: re-inserting on a hit keeps the oldest first.
  const entries = new Map<
    string,
    { readonly sha256: string; readonly tools: readonly PinnedTool[] }
  >();
  return {
    get(connectorId, sha256, raw) {
      const hit = entries.get(connectorId);
      if (hit !== undefined && hit.sha256 === sha256) {
        entries.delete(connectorId);
        entries.set(connectorId, hit);
        return hit.tools;
      }
      const tools = deepFreeze(parseToolsSnapshot(raw()));
      entries.delete(connectorId);
      entries.set(connectorId, { sha256, tools });
      while (entries.size > max) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return tools;
    },
    known() {
      return [...entries].map(([id, e]) => [id, e.sha256]);
    },
    has(connectorId, sha256) {
      return entries.get(connectorId)?.sha256 === sha256;
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/** The server's cache: far more than any install's connectors (a few kilobytes each, parsed). */
export const parsedSnapshots = createParsedSnapshots(256);
