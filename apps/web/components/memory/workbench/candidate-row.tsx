"use client";

import { useId, useState } from "react";
import type { MemoryItem, MemoryItemsApi } from "../../../lib/memory/items-api";
import {
  LAYER_LABELS,
  VERDICT_LABELS,
  formatBytes,
  type PreviewCandidate,
  type PreviewItem,
  type PreviewLayer,
} from "../../../lib/memory/workbench-api";
import { visible } from "../../../lib/security/visible";
import { Badge, Button, Notice } from "../../ui/console";
import { KIND_LABELS } from "../item-fields";
import { ItemRow, shortName, type Done } from "../item-row";
import { ScoreDetails } from "./score-details";

/** What a row may do (MW-11): the viewer's existing rights, decided by the Workbench. */
export interface RowEditing {
  readonly api: MemoryItemsApi;
  /** May the viewer change memories of this layer here (the server decides again). */
  readonly canChange: (layer: PreviewLayer) => boolean;
  readonly canSetPolicy: boolean;
  /** The preview is running again: Change stays off until its answer arrives. */
  readonly busy: boolean;
  /** A change was saved: the Workbench shows it (with Undo) and runs the preview again. */
  readonly onChanged: (item: MemoryItem, done: Done) => void;
}

/**
 * One memory in the Workbench (§5.3): statement, layer, kind, verdict, bytes when picked;
 * **Details** (score parts, matched words, similarity against the best) and, where the viewer may
 * change it, **Change** (MW-11): the memory as the Memories tab shows it (Edit, Pin, Archive, tags
 * through the same save checks, versions and audit), loaded on demand.
 */
export function CandidateRow({
  item,
  layer,
  candidate,
  bytes,
  editing,
}: {
  readonly item: PreviewItem;
  readonly layer: PreviewLayer;
  readonly candidate: PreviewCandidate | undefined;
  readonly bytes?: number;
  readonly editing: RowEditing;
}) {
  const name = shortName(item.statement);
  const detailsId = useId();
  const [open, setOpen] = useState(false);
  const [full, setFull] = useState<MemoryItem | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const changeable = editing.canChange(layer) && !(item.policy && !editing.canSetPolicy);
  const verdict = candidate?.verdict;

  const startChange = async () => {
    setLoadError(null);
    setLoading(true);
    const res = await editing.api.get(item.scope, item.id);
    setLoading(false);
    if (res.ok) setFull(res.data);
    else setLoadError(res.error.message);
  };

  return (
    <li
      aria-label={name}
      data-workbench-item={item.id}
      tabIndex={-1}
      className="box-border rounded-md border border-console-border p-3 focus:outline-2 focus:outline-console-accent"
    >
      <p className="m-0 [overflow-wrap:anywhere] whitespace-pre-wrap">{visible(item.statement)}</p>
      <p className="m-0 mt-2 flex flex-wrap items-center gap-1 text-sm text-console-muted">
        <Badge>{LAYER_LABELS[layer]}</Badge>
        <span>{KIND_LABELS[item.kind]}</span>
        {item.pinned && <Badge tone="accent">Pinned</Badge>}
        {item.held && <Badge>Held</Badge>}
        {verdict !== undefined && verdict !== "picked" && (
          <Badge tone="attention">{VERDICT_LABELS[verdict]}</Badge>
        )}
        {bytes !== undefined && <span>{formatBytes(bytes)}</span>}
      </p>
      {candidate !== undefined && verdict !== "picked" && (
        <p className="m-0 mt-1 text-sm">{candidate.reason}</p>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {candidate !== undefined && (
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            aria-controls={detailsId}
            aria-label={`Details: ${name}`}
            onClick={() => setOpen((o) => !o)}
          >
            Details
          </Button>
        )}
        {changeable && full === null && (
          <Button
            size="sm"
            aria-label={`Change: ${name}`}
            disabled={loading || editing.busy}
            aria-busy={loading || undefined}
            onClick={() => void startChange()}
          >
            Change
          </Button>
        )}
      </div>
      {candidate !== undefined && (
        <div id={detailsId} hidden={!open}>
          {open && <ScoreDetails candidate={candidate} />}
        </div>
      )}
      {loadError !== null && (
        <Notice tone="error">
          <p>{loadError}</p>
        </Notice>
      )}
      {full !== null && (
        <ul aria-label={`Change ${name}`} className="m-0 mt-2 list-none p-0">
          <ItemRow
            item={full}
            api={editing.api}
            known={new Map([[full.id, full]])}
            canSetPolicy={editing.canSetPolicy}
            onRefreshed={setFull}
            onChanged={(after, done) => {
              setFull(after);
              editing.onChanged(after, done);
            }}
          />
        </ul>
      )}
    </li>
  );
}
