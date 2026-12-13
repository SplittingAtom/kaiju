"use client";

import { XIcon } from "lucide-react";
import type { Dispatch, DragEvent } from "react";
import type { Column, PreviewItem, Tile } from "../../../lib/skills/quick-setup-api";
import { canRemoveFrom, type ColumnItem } from "../../../lib/skills/quick-setup-staging";
import { Badge, Button, RowMenu, type RowMenuItem } from "../../ui/console";
import { ACCESS_SHORT, COLUMNS, COLUMN_LABELS, VERDICT_TONE, verdictText } from "./labels";
import { PendingFields, type PendingHandlers } from "./pending-fields";

export type TileDrag =
  | { readonly kind: "tile"; readonly tile: Tile; readonly from: Column }
  | { readonly kind: "pending"; readonly id: string };

export interface TileActions {
  /** Where a copy or move may go (Team needs a chosen Workspace). */
  readonly canPlaceIn: (column: Column) => boolean;
  readonly place: (drag: TileDrag, to: Column, mode: "copy" | "move") => void;
  readonly remove: (tile: Tile, from: Column) => void;
  readonly drop: (id: string) => void;
  readonly handlers: PendingHandlers;
  readonly setDrag: Dispatch<TileDrag | null>;
}

function menuItems(
  drag: TileDrag,
  from: Column,
  actions: TileActions,
  removable: (() => void) | null,
): RowMenuItem[] {
  const items: RowMenuItem[] = [];
  for (const to of COLUMNS.filter((c) => c !== from)) {
    const disabled = !actions.canPlaceIn(to);
    items.push({
      id: `copy-${to}`,
      label: `Copy to ${COLUMN_LABELS[to]}`,
      disabled,
      onSelect: () => actions.place(drag, to, "copy"),
    });
    if (from !== "mine") {
      items.push({
        id: `move-${to}`,
        label: `Move to ${COLUMN_LABELS[to]}`,
        disabled,
        onSelect: () => actions.place(drag, to, "move"),
      });
    }
  }
  if (removable) {
    items.push({
      id: "remove",
      label: `Remove from ${COLUMN_LABELS[from]}`,
      destructive: true,
      onSelect: removable,
    });
  }
  return items;
}

/** One skill in a column: name, version, scan verdict, team access, and its actions. */
export function SkillTile({
  item,
  column,
  preview,
  actions,
  onUndo,
}: {
  readonly item: ColumnItem;
  readonly column: Column;
  readonly preview: PreviewItem | undefined;
  readonly actions: TileActions;
  readonly onUndo: (id: string) => void;
}) {
  const pending = item.kind === "pending";
  const tile = pending ? item.change.tile : item.tile;
  const removal = pending ? null : item.removal;
  const drag: TileDrag = pending
    ? { kind: "pending", id: item.change.id }
    : { kind: "tile", tile, from: column };
  const access = pending
    ? column === "team"
      ? ACCESS_SHORT[item.change.access]
      : null
    : tile.access
      ? ACCESS_SHORT[tile.access]
      : null;
  const verdict = pending && preview ? preview.verdict : tile.verdict;
  const canRemove = !pending && removal === null && canRemoveFrom(column);
  const items = menuItems(
    drag,
    column,
    actions,
    canRemove ? () => actions.remove(tile, column) : null,
  );

  return (
    <li
      draggable={removal === null}
      onDragStart={(e: DragEvent) => {
        e.dataTransfer.effectAllowed = "copyMove";
        e.dataTransfer.setData("text/plain", tile.name);
        actions.setDrag(drag);
      }}
      onDragEnd={() => actions.setDrag(null)}
      data-pending={pending ? "true" : undefined}
      className={`list-none rounded-md border p-2 ${pending ? "border-dashed border-console-accent" : "border-console-border"} bg-console-panel`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="m-0 font-medium break-words">{tile.name}</p>
          <p className="m-0 text-xs text-console-muted">
            {tile.semver ? `v${tile.semver}` : "No version"}
            {access ? ` · ${access}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {items.length > 0 && removal === null && (
            <RowMenu label={`Move ${tile.name} to…`} items={items} />
          )}
          {canRemove && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove ${tile.name} from ${COLUMN_LABELS[column]}`}
              onClick={() => actions.remove(tile, column)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          )}
          {pending && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Cancel the staged change for ${tile.name}`}
              onClick={() => actions.drop(item.change.id)}
            >
              <XIcon aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1">
        <Badge tone={verdict ? VERDICT_TONE[verdict] : "neutral"}>{verdictText(verdict)}</Badge>
        {pending && <Badge tone="accent">Pending</Badge>}
        {tile.state === "deprecated" && <Badge>Deprecated</Badge>}
        {tile.state === "pending_review" && <Badge tone="attention">Waiting for review</Badge>}
        {removal && <Badge tone="failed">Pending removal</Badge>}
      </div>
      {removal && (
        <Button size="sm" className="mt-2" onClick={() => onUndo(removal.id)}>
          Undo removal of {tile.name}
        </Button>
      )}
      {pending && (
        <div className="mt-2">
          <PendingFields change={item.change} preview={preview} handlers={actions.handlers} />
        </div>
      )}
    </li>
  );
}
