import { parseToolsSnapshot, type PinnedTool } from "@kaiju/db";

/**
 * KOBE-1153: parsed connector tools snapshots, kept per process. Parsing one runs every tool
 * through the pinned-tool schema (fail closed, `parseToolsSnapshot`); a run start did it for every
 * team connector on every send (~10–20 ms for a team with five connectors on the test install).
 *
 * Content addressed: an entry is keyed by the connector and the SHA-256 of its stored snapshot,
 * which the caller reads in the same statement as everything else about the connector. A changed
 * snapshot (pin, drift, re-approval) has another hash, so a parse is only ever served for the
 * exact content it was made from. One entry per connector, least recently used dropped first.
 *
 * A caller that tells Postgres "I hold these" takes `pinned()` first and uses only that view for
 * the rows Postgres then leaves out: an eviction or a newer hash stored by a concurrent read
 * meanwhile cannot leave it without the parse it said it had (PR #1128 review).
 */
export interface SnapshotEntry {
  readonly sha256: string;
  readonly tools: readonly PinnedTool[];
}

export interface ParsedSnapshots {
  /** The parse of `connectorId`'s snapshot with this hash; `raw` is that snapshot's content. */
  parse(connectorId: string, sha256: string, raw: unknown): readonly PinnedTool[];
  /** A copy of what is held now, unaffected by later changes to the cache. */
  pinned(): ReadonlyMap<string, SnapshotEntry>;
  /** Holds `entry` again (most recently used), unless a different hash is held for the connector. */
  keep(connectorId: string, entry: SnapshotEntry): void;
  has(connectorId: string, sha256: string): boolean;
}

export function createParsedSnapshots(max: number): ParsedSnapshots {
  // A Map iterates in insertion order: re-inserting on use keeps the least recently used first.
  const entries = new Map<string, SnapshotEntry>();
  const put = (connectorId: string, entry: SnapshotEntry) => {
    entries.delete(connectorId);
    entries.set(connectorId, entry);
    while (entries.size > max) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  };
  return {
    parse(connectorId, sha256, raw) {
      const hit = entries.get(connectorId);
      if (hit !== undefined && hit.sha256 === sha256) {
        put(connectorId, hit);
        return hit.tools;
      }
      const entry = { sha256, tools: deepFreeze(parseToolsSnapshot(raw)) };
      put(connectorId, entry);
      return entry.tools;
    },
    pinned() {
      return new Map(entries);
    },
    keep(connectorId, entry) {
      const held = entries.get(connectorId);
      if (held !== undefined && held.sha256 !== entry.sha256) return;
      put(connectorId, entry);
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
