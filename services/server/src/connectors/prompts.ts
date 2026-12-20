import {
  checkConnectorPrompt,
  connectorPromptHash,
  type ConnectorPromptDefinition,
  type ConnectorPromptState,
  type ProposedConnectorPrompt,
} from "@kaiju/db";

/**
 * Connector prompts, pin and drift (KOBE-988, MCP-6): the refresh lists a connector's prompts and
 * compares each definition (name, title, description, arguments; hashed by Kaiju) with what
 * `connector_prompts` holds. Pure: prompt-refresh.ts reads and writes the rows.
 *
 * | Live listing                   | Stored              | Result                                  |
 * | ------------------------------ | ------------------- | --------------------------------------- |
 * | same hash                      | any                 | unchanged                               |
 * | same as the approved, again    | drifted             | `approved` again, no event              |
 * | changed                        | approved            | `drifted`, live one in `proposed`       |
 * | changed (again)                | drifted             | `proposed` replaced                     |
 * | changed                        | proposed, rejected  | `proposed` with the new definition      |
 * | new name                       | none                | `proposed` (offered nowhere)            |
 * | missing from a full listing    | any                 | deleted (no longer offered)             |
 * | missing from a cut listing     | any                 | kept                                    |
 *
 * Only `approved` prompts are ever offered; a drifted one is held until a Site admin approves the
 * live definition, like a drifted tool.
 */

export interface StoredPrompt {
  readonly id: string;
  readonly name: string;
  readonly pinnedHash: string;
  readonly state: ConnectorPromptState;
  readonly proposed: ProposedConnectorPrompt | null;
}

export interface LivePrompt {
  readonly definition: ConnectorPromptDefinition;
  readonly hash: string;
}

export interface LivePrompts {
  readonly prompts: readonly LivePrompt[];
  /** Entries the proxy or Kaiju could not pin (malformed, duplicated, over a cap). */
  readonly invalid: number;
  /** The listing was cut: nothing missing from it is removed. */
  readonly truncated: boolean;
}

/** The checked listing from the proxy's answer: each entry pinned by hash, duplicates refused. */
export function livePrompts(
  entries: readonly unknown[],
  invalid: number,
  truncated: boolean,
): LivePrompts {
  const seen = new Set<string>();
  const prompts: LivePrompt[] = [];
  let refused = invalid;
  for (const raw of entries) {
    const definition = checkConnectorPrompt(raw);
    if (definition === null || seen.has(definition.name)) {
      refused += 1;
      continue;
    }
    seen.add(definition.name);
    prompts.push({ definition, hash: connectorPromptHash(definition) });
  }
  return { prompts, invalid: refused, truncated };
}

export type PromptWrite =
  | { readonly kind: "insert"; readonly live: LivePrompt }
  | { readonly kind: "seen"; readonly id: string }
  | {
      readonly kind: "update";
      readonly id: string;
      readonly state: ConnectorPromptState;
      /** Replaces the pinned definition (an unapproved row takes the live one). */
      readonly definition?: LivePrompt;
      readonly proposed: ProposedConnectorPrompt | null;
    }
  | { readonly kind: "delete"; readonly id: string };

export interface PromptDrift {
  readonly writes: readonly PromptWrite[];
  readonly changed: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

function changedRow(row: StoredPrompt, live: LivePrompt): PromptWrite | undefined {
  if (live.hash === row.pinnedHash) {
    return row.state === "drifted"
      ? { kind: "update", id: row.id, state: "approved", proposed: null }
      : undefined;
  }
  if (row.state === "approved" || row.state === "drifted") {
    if (row.proposed?.hash === live.hash) return undefined;
    return {
      kind: "update",
      id: row.id,
      state: "drifted",
      proposed: { definition: live.definition, hash: live.hash },
    };
  }
  // Never approved, or rejected: the new definition waits for review.
  return { kind: "update", id: row.id, state: "proposed", definition: live, proposed: null };
}

export function applyPromptDrift(stored: readonly StoredPrompt[], live: LivePrompts): PromptDrift {
  const byName = new Map(stored.map((r) => [r.name, r]));
  const writes: PromptWrite[] = [];
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const p of live.prompts) {
    const row = byName.get(p.definition.name);
    if (row === undefined) {
      writes.push({ kind: "insert", live: p });
      added.push(p.definition.name);
      continue;
    }
    const write = changedRow(row, p);
    if (write === undefined) {
      writes.push({ kind: "seen", id: row.id });
      continue;
    }
    writes.push(write);
    // A drifted prompt returning to its approval is no event.
    if (!(write.kind === "update" && write.state === "approved")) changed.push(row.name);
  }
  if (!live.truncated) {
    const listed = new Set(live.prompts.map((p) => p.definition.name));
    for (const row of stored) {
      if (listed.has(row.name)) continue;
      writes.push({ kind: "delete", id: row.id });
      removed.push(row.name);
    }
  }
  return { writes, changed, added, removed };
}
