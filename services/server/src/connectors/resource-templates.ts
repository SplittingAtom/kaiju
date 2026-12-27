import {
  checkConnectorResourceTemplate,
  connectorResourceTemplateHash,
  type ConnectorResourceTemplateDefinition,
  type ConnectorResourceTemplateState,
  type ProposedResourceTemplate,
} from "@kaiju/db";

/**
 * Connector resource templates, pin and drift (KOBE-1119, RS-1; CR-2): the refresh lists a
 * connector's resource templates and compares each definition (uriTemplate, name, title,
 * description, mimeType; hashed by Kaiju) with what `connector_resource_templates` holds. Pure:
 * resource-refresh.ts reads and writes the rows.
 *
 * | Live listing                | Stored                         | Result                           |
 * | --------------------------- | ------------------------------ | -------------------------------- |
 * | same hash                   | pending, approved              | unchanged                        |
 * | same as the approved, again | disabled with a proposal       | `approved` again, no event       |
 * | same hash                   | disabled by a Site admin       | unchanged (stays off)            |
 * | changed                     | approved                       | `disabled`, live one `proposed`  |
 * | changed                     | disabled                       | `proposed` set or replaced       |
 * | changed                     | pending                        | `pending` with the new one       |
 * | new URI template            | none                           | `pending` (offered nowhere)      |
 * | missing from a full listing | any                            | deleted                          |
 * | missing from a cut listing  | any                            | kept                             |
 *
 * Only `approved` templates are ever offered to agents.
 */

export interface StoredTemplate {
  readonly id: string;
  readonly uriTemplate: string;
  readonly pinnedHash: string;
  readonly state: ConnectorResourceTemplateState;
  /** Set only when a Site admin approved the pinned definition at some point. */
  readonly approvedAt: Date | null;
  readonly proposed: ProposedResourceTemplate | null;
}

export interface LiveTemplate {
  readonly definition: ConnectorResourceTemplateDefinition;
  readonly hash: string;
}

export interface LiveTemplates {
  readonly templates: readonly LiveTemplate[];
  /** Entries the proxy or Kaiju could not pin (malformed, `ui://`, duplicated, over a cap). */
  readonly invalid: number;
  /** The listing was cut: nothing missing from it is removed. */
  readonly truncated: boolean;
}

/** The checked listing from the proxy's answer: each entry pinned by hash, duplicates refused. */
export function liveTemplates(
  entries: readonly unknown[],
  invalid: number,
  truncated: boolean,
  max: number,
): LiveTemplates {
  const seen = new Set<string>();
  const templates: LiveTemplate[] = [];
  let refused = invalid;
  let cut = truncated;
  for (const raw of entries) {
    const definition = checkConnectorResourceTemplate(raw);
    if (definition === null || seen.has(definition.uriTemplate)) {
      refused += 1;
      continue;
    }
    if (templates.length >= max) {
      cut = true;
      break;
    }
    seen.add(definition.uriTemplate);
    templates.push({ definition, hash: connectorResourceTemplateHash(definition) });
  }
  return { templates, invalid: refused, truncated: cut };
}

export type TemplateWrite =
  | { readonly kind: "insert"; readonly live: LiveTemplate }
  | { readonly kind: "seen"; readonly id: string }
  | {
      readonly kind: "update";
      readonly id: string;
      readonly state: ConnectorResourceTemplateState;
      /** Replaces the pinned definition (a pending row takes the live one). */
      readonly definition?: LiveTemplate;
      readonly proposed: ProposedResourceTemplate | null;
    }
  | { readonly kind: "delete"; readonly id: string };

export interface TemplateDrift {
  readonly writes: readonly TemplateWrite[];
  readonly changed: number;
  readonly added: number;
  readonly removed: number;
}

function changedRow(row: StoredTemplate, live: LiveTemplate): TemplateWrite | undefined {
  if (live.hash === row.pinnedHash) {
    // A drifted approval whose server went back to the approved definition is approved again;
    // a template a Site admin turned off stays off.
    return row.state === "disabled" && row.proposed !== null && row.approvedAt !== null
      ? { kind: "update", id: row.id, state: "approved", proposed: null }
      : undefined;
  }
  if (row.state === "pending") {
    return { kind: "update", id: row.id, state: "pending", definition: live, proposed: null };
  }
  if (row.proposed?.hash === live.hash) return undefined;
  return {
    kind: "update",
    id: row.id,
    state: "disabled",
    proposed: { definition: live.definition, hash: live.hash },
  };
}

export function applyTemplateDrift(
  stored: readonly StoredTemplate[],
  live: LiveTemplates,
): TemplateDrift {
  const byUri = new Map(stored.map((r) => [r.uriTemplate, r]));
  const writes: TemplateWrite[] = [];
  let changed = 0;
  let added = 0;
  let removed = 0;
  for (const t of live.templates) {
    const row = byUri.get(t.definition.uriTemplate);
    if (row === undefined) {
      writes.push({ kind: "insert", live: t });
      added += 1;
      continue;
    }
    const write = changedRow(row, t);
    if (write === undefined) {
      writes.push({ kind: "seen", id: row.id });
      continue;
    }
    writes.push(write);
    // A drifted template returning to its approval is no event.
    if (!(write.kind === "update" && write.state === "approved")) changed += 1;
  }
  if (!live.truncated) {
    const listed = new Set(live.templates.map((t) => t.definition.uriTemplate));
    for (const row of stored) {
      if (listed.has(row.uriTemplate)) continue;
      writes.push({ kind: "delete", id: row.id });
      removed += 1;
    }
  }
  return { writes, changed, added, removed };
}
