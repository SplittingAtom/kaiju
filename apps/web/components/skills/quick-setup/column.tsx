"use client";

import { useState, type ReactNode } from "react";
import type { Column, PreviewItem } from "../../../lib/skills/quick-setup-api";
import type { ColumnItem } from "../../../lib/skills/quick-setup-staging";
import { COLUMN_LABELS } from "./labels";
import { SkillTile, type TileActions, type TileDrag } from "./tile";

/** One of the three columns: a drop target (drag copies, Alt-drag moves) listing its tiles. */
export function QuickSetupColumn({
  column,
  items,
  previews,
  actions,
  drag,
  header,
  empty,
  onUndo,
}: {
  readonly column: Column;
  readonly items: readonly ColumnItem[] | null;
  readonly previews: readonly PreviewItem[];
  readonly actions: TileActions;
  readonly drag: TileDrag | null;
  readonly header?: ReactNode;
  readonly empty: string;
  readonly onUndo: (id: string) => void;
}) {
  const [over, setOver] = useState(false);
  const accepts = drag !== null && items !== null && actions.canPlaceIn(column);
  return (
    <section
      aria-label={COLUMN_LABELS[column]}
      onDragOver={(e) => {
        if (!accepts) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = e.altKey ? "move" : "copy";
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        if (!accepts || !drag) return;
        e.preventDefault();
        actions.place(drag, column, e.altKey ? "move" : "copy");
        actions.setDrag(null);
      }}
      className={`min-w-0 rounded-lg border p-3 ${over ? "border-console-accent bg-console-panel" : "border-console-border"}`}
    >
      <h2 className="m-0 mb-2 text-base font-semibold">{COLUMN_LABELS[column]}</h2>
      {header}
      {items === null || items.length === 0 ? (
        <p className="m-0 text-sm text-console-muted">{empty}</p>
      ) : (
        <ul className="m-0 flex flex-col gap-2 p-0">
          {items.map((item) => {
            const id = item.kind === "pending" ? item.change.id : item.tile.ref.skillId;
            return (
              <SkillTile
                key={`${item.kind}-${item.kind === "tile" ? item.tile.ref.kind : ""}${id}`}
                item={item}
                column={column}
                preview={
                  item.kind === "pending"
                    ? previews.find((p) => p.id === item.change.id)
                    : undefined
                }
                actions={actions}
                onUndo={onUndo}
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}
