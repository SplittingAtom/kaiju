"use client";

import type { ApplyResult, PreviewItem } from "../../../lib/skills/quick-setup-api";
import { Badge, Button, Dialog, DialogClose } from "../../ui/console";
import { COLUMN_LABELS, VERDICT_TONE, verdictText } from "./labels";

const VERB = { add: "Copy", move: "Move", remove: "Remove" } as const;

function line(item: PreviewItem): string {
  const verb = VERB[item.op];
  if (item.op === "remove") return `${verb} ${item.name} from ${COLUMN_LABELS[item.from]}`;
  const to = item.to ? COLUMN_LABELS[item.to] : "";
  return item.op === "move"
    ? `${verb} ${item.name} from ${COLUMN_LABELS[item.from]} to ${to}`
    : `${verb} ${item.name} to ${to}`;
}

/** Save: every staged change with its scan result; confirm applies; then each result. */
export function SaveDialog({
  open,
  items,
  results,
  pending,
  onConfirm,
  onClose,
  returnFocus,
}: {
  readonly open: boolean;
  readonly items: readonly PreviewItem[];
  readonly results: readonly ApplyResult[] | null;
  readonly pending: boolean;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  readonly returnFocus: () => HTMLElement | null;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={results ? "QuickSetup results" : "Save these changes?"}
      description={
        results
          ? "Each change was applied on its own; a failure leaves the others in place."
          : `${items.length} ${items.length === 1 ? "change" : "changes"} will be applied now.`
      }
      returnFocus={returnFocus}
    >
      <div role="status" aria-live="polite" className="mb-4">
        <ul className="m-0 flex flex-col gap-2 p-0">
          {items.map((item) => {
            const result = results?.find((r) => r.id === item.id);
            return (
              <li key={item.id} className="list-none text-sm">
                <span className="font-medium">{line(item)}</span>{" "}
                <Badge tone={item.verdict ? VERDICT_TONE[item.verdict] : "neutral"}>
                  {verdictText(item.verdict)}
                </Badge>
                {result && (
                  <p
                    className={`m-0 text-xs ${result.ok ? "text-console-muted" : "text-console-danger"}`}
                  >
                    {result.ok ? "Done" : result.code === "partly_done" ? "Partly done" : "Failed"}:{" "}
                    {result.message}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex justify-end gap-2">
        {results ? (
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <DialogClose asChild>
              <Button disabled={pending}>Cancel</Button>
            </DialogClose>
            <Button variant="primary" disabled={pending} onClick={onConfirm}>
              Apply changes
            </Button>
          </>
        )}
      </div>
    </Dialog>
  );
}
