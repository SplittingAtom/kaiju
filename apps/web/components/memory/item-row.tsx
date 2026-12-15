"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { MemoryItem, MemoryItemsApi } from "../../lib/memory/items-api";
import { visible } from "../../lib/security/visible";
import { Notice } from "../ui/console";
import { CheckProblem, itemAnchor, useCheckedSave } from "./item-checks";
import { useItemEdit, type Done, type FocusAfter } from "./item-edit";
import { editButtonId, pinButtonId, policyButtonId } from "./item-row-ids";
import { ItemActions, ItemEditForm, ItemSummary } from "./item-row-parts";

export type { Done, FocusAfter } from "./item-edit";

/** Names a row's buttons: the statement's start, as plain text. */
export const shortName = (statement: string) => {
  const text = visible(statement.replace(/\s+/g, " ").trim());
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
};

export { editButtonId, pinButtonId, policyButtonId } from "./item-row-ids";

/**
 * One memory: its statement (plain text, hidden characters escaped), kind, tags and pin, with
 * Edit, Pin and Archive (Restore when archived) as icons named after it. Every change goes through
 * the save checks; the server's answer goes to `onChanged` with a way back for the Undo bar and
 * where focus goes next. Edit opens the form in the row, or calls `onEdit` (the console's side
 * panel, KOBE-997). A version conflict keeps the draft: Reload shows the saved text beside it and
 * saves over it.
 */
export function ItemRow({
  item,
  api,
  known,
  onChanged,
  onRefreshed,
  onEdit,
  readOnly = false,
  canSetPolicy = false,
  extra,
}: {
  readonly item: MemoryItem;
  readonly api: MemoryItemsApi;
  readonly known: ReadonlyMap<string, MemoryItem>;
  readonly onChanged: (item: MemoryItem, done: Done, focus: FocusAfter) => void;
  /** The item as saved now (Reload after a conflict); no Undo. */
  readonly onRefreshed: (item: MemoryItem) => void;
  /** Edits elsewhere (the console's side panel) instead of in the row; gets the Edit icon. */
  readonly onEdit?: ((item: MemoryItem, trigger: HTMLElement) => void) | undefined;
  /** Shown without actions (a member, or a scope the caller doesn't curate; KOBE-385). */
  readonly readOnly?: boolean;
  /**
   * The caller sets Policy (Site admins, `site.memory.policy`): a Site item gets the Policy
   * toggle. Without it a Policy item is read-only (Site stewards never change Policy).
   */
  readonly canSetPolicy?: boolean;
  /** More for an active row the caller acts on (Propose to Site on Workspace memories, KOBE-404). */
  readonly extra?: ReactNode;
}) {
  /** Cancel: back to Edit once the form is gone. */
  const [refocus, setRefocus] = useState(false);
  const edit = useItemEdit({ item, api, onChanged, onRefreshed });
  const actions = useCheckedSave();
  const { save } = actions;
  const busy = edit.busy || actions.busy;
  const problem = edit.problem ?? actions.problem;
  const name = shortName(item.statement);
  const archived = item.status !== "active";
  // No actions: read-only callers, superseded history, and Policy for anyone who can't set it.
  const locked = readOnly || item.status === "superseded" || (item.policy && !canSetPolicy);
  // A Site memory shown to someone who doesn't curate it here (My memory, the Workspace console)
  // says who set it, and never where it came from (KOBE-670; KOBE-403 provenance rules).
  const setBySite = item.scope === "site" && readOnly;
  const draft = edit.draft;

  useEffect(() => {
    if (!refocus || draft !== null) return;
    document.getElementById(editButtonId(item.id))?.focus();
    setRefocus(false);
  }, [refocus, draft, item.id]);

  const close = () => {
    edit.close();
    setRefocus(true);
  };

  const startEdit = (trigger: HTMLElement) => {
    actions.clear();
    if (onEdit) onEdit(item, trigger);
    else edit.start();
  };

  /** Reload after a conflict (an edit's or an action's): the item as saved now. */
  const reload = async () => {
    await edit.reload();
    actions.clear();
  };

  const togglePin = () =>
    void save(
      () => api.pin(item, !item.pinned),
      (after) =>
        onChanged(
          after,
          {
            message: after.pinned ? "Pinned." : "Unpinned.",
            undo: () => api.pin(after, !after.pinned),
          },
          pinButtonId(after.id),
        ),
    );

  const togglePolicy = () =>
    void save(
      () => api.patch(item, { expectedVersion: item.version, policy: !item.policy }),
      (after) =>
        onChanged(
          after,
          {
            message: after.policy ? "Made Policy." : "No longer Policy.",
            undo: () => api.patch(after, { expectedVersion: after.version, policy: !after.policy }),
          },
          policyButtonId(after.id),
        ),
    );

  const archive = () =>
    void save(
      () => api.archive(item),
      (after) =>
        onChanged(after, { message: "Archived.", undo: (o) => api.restore(after, o) }, "group"),
    );

  const restore = () =>
    void save(
      (o) => api.restore(item, o),
      (after) =>
        onChanged(after, { message: "Restored.", undo: () => api.archive(after) }, "archive"),
    );

  return (
    <li
      id={itemAnchor(item.id)}
      tabIndex={-1}
      aria-label={name}
      className="box-border rounded-md border border-console-border p-3 focus:outline-2 focus:outline-console-accent"
    >
      {draft === null ? (
        <>
          <ItemSummary item={item} setBySite={setBySite} />
          {!locked && (
            <ItemActions
              item={item}
              name={name}
              busy={busy}
              canSetPolicy={canSetPolicy}
              startEdit={startEdit}
              togglePin={togglePin}
              togglePolicy={togglePolicy}
              archive={archive}
              restore={restore}
            />
          )}
          {!locked && !archived && extra}
        </>
      ) : (
        <ItemEditForm
          item={item}
          name={name}
          draft={draft}
          moved={edit.moved}
          invalid={edit.invalid}
          busy={busy}
          setDraft={edit.setDraft}
          submitEdit={edit.submit}
          close={close}
        />
      )}
      {problem && (
        <CheckProblem problem={problem} known={known} busy={busy} onReload={() => void reload()} />
      )}
      {edit.reloadError && (
        <Notice tone="error">
          <p>{edit.reloadError}</p>
        </Notice>
      )}
    </li>
  );
}
