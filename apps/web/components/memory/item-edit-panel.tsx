"use client";

import type { MemoryItem, MemoryItemsApi } from "../../lib/memory/items-api";
import { Notice, useEntityPanelControls } from "../ui/console";
import { CheckProblem } from "./item-checks";
import { useItemEdit, type Done, type FocusAfter } from "./item-edit";
import { shortName } from "./item-row";
import { ItemEditForm } from "./item-row-parts";

/**
 * One memory's edit form in the console's side panel (KOBE-997, LP-1): the row's form with the
 * same save checks, Undo and conflict handling. `item` is the list's current copy, so a save
 * meanwhile shows beside the draft. Saving (or nothing changed) calls `onClose`; Cancel asks the
 * panel to close, through its "Discard your changes?" guard.
 */
export function ItemEditPanel({
  item,
  api,
  known,
  onChanged,
  onRefreshed,
  onClose,
}: {
  readonly item: MemoryItem;
  readonly api: MemoryItemsApi;
  readonly known: ReadonlyMap<string, MemoryItem>;
  readonly onChanged: (item: MemoryItem, done: Done, focus: FocusAfter) => void;
  readonly onRefreshed: (item: MemoryItem) => void;
  readonly onClose: () => void;
}) {
  const { requestClose } = useEntityPanelControls();
  const edit = useItemEdit({
    item,
    api,
    onChanged,
    onRefreshed,
    onClosed: onClose,
    initiallyOpen: true,
  });
  if (edit.draft === null) return null;
  return (
    <>
      <ItemEditForm
        item={item}
        name={shortName(item.statement)}
        draft={edit.draft}
        moved={edit.moved}
        invalid={edit.invalid}
        busy={edit.busy}
        setDraft={edit.setDraft}
        submitEdit={edit.submit}
        close={requestClose}
      />
      {edit.problem && (
        <CheckProblem
          problem={edit.problem}
          known={known}
          busy={edit.busy}
          onReload={() => void edit.reload()}
        />
      )}
      {edit.reloadError && (
        <Notice tone="error">
          <p>{edit.reloadError}</p>
        </Notice>
      )}
    </>
  );
}
