"use client";

import { useState } from "react";
import type { ApiResult } from "../../lib/api/client";
import type { MemoryItem, MemoryItemsApi, Overrides } from "../../lib/memory/items-api";
import { useCheckedSave } from "./item-checks";
import { draftError, parseTags, type Draft } from "./item-fields";
import { editButtonId } from "./item-row-ids";

/** A change that was made, as the Undo bar shows it. */
export interface Done {
  readonly message: string;
  readonly undo?: (overrides: Overrides) => Promise<ApiResult<MemoryItem>>;
}

/** Where focus goes once the lists show a change: an element id, or the row's group heading. */
export type FocusAfter = string | "group" | "archive";

const sameTags = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((t, i) => t === b[i]);

/**
 * How an edit is undone: a statement-only edit by copying the version before it (revert);
 * anything else by setting the fields back.
 */
function editUndo(
  api: MemoryItemsApi,
  before: MemoryItem,
  after: MemoryItem,
  changed: {
    readonly statementChanged: boolean;
    readonly kindChanged: boolean;
    readonly tagsChanged: boolean;
  },
): NonNullable<Done["undo"]> {
  const { statementChanged, kindChanged, tagsChanged } = changed;
  return statementChanged && !kindChanged && !tagsChanged
    ? (o) => api.revert(after, before.version, after.version, o)
    : (o) =>
        api.patch(
          after,
          {
            expectedVersion: after.version,
            ...(statementChanged ? { statement: before.statement } : {}),
            ...(kindChanged ? { kind: before.kind } : {}),
            ...(tagsChanged ? { tags: before.tags } : {}),
          },
          o,
        );
}

const draftOf = (item: MemoryItem): Draft => ({
  statement: item.statement,
  kind: item.kind,
  tags: item.tags.join(", "),
});

/**
 * Editing one memory (statement, kind, tags) through the KOBE-379 save checks, inline in its row
 * (My memory) or in the console's side panel (KOBE-997): the draft, the version it started from
 * (a newer `item.version` means someone saved meanwhile, `moved`), why it is refused, and Reload
 * after a conflict. `start` opens a draft at once when `initiallyOpen`.
 */
export function useItemEdit({
  item,
  api,
  onChanged,
  onRefreshed,
  onClosed,
  initiallyOpen = false,
}: {
  readonly item: MemoryItem;
  readonly api: MemoryItemsApi;
  readonly onChanged: (item: MemoryItem, done: Done, focus: FocusAfter) => void;
  readonly onRefreshed: (item: MemoryItem) => void;
  /** The draft closed: saved, cancelled or nothing changed. */
  readonly onClosed?: () => void;
  readonly initiallyOpen?: boolean;
}) {
  const [draft, setDraft] = useState<Draft | null>(initiallyOpen ? draftOf(item) : null);
  const [base, setBase] = useState(item.version);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [reloadError, setReloadError] = useState<string | null>(null);
  const { busy, problem, save, clear } = useCheckedSave();
  const moved = draft !== null && item.version !== base;

  const close = () => {
    clear();
    setDraft(null);
    onClosed?.();
  };

  const start = () => {
    clear();
    setInvalid(null);
    setBase(item.version);
    setDraft(draftOf(item));
  };

  const reload = async () => {
    setReloadError(null);
    const res = await api.get(item.scope, item.id);
    if (!res.ok) return setReloadError(res.error.message);
    clear();
    onRefreshed(res.data);
  };

  const submit = () => {
    if (draft === null) return;
    const bad = draftError(draft);
    setInvalid(bad);
    if (bad) return;
    const tags = parseTags(draft.tags);
    const statementChanged = draft.statement !== item.statement;
    const kindChanged = draft.kind !== item.kind;
    const tagsChanged = !sameTags(tags, item.tags);
    if (!statementChanged && !kindChanged && !tagsChanged) return close();
    const before = item;
    void save(
      (o) =>
        api.patch(
          before,
          {
            expectedVersion: before.version,
            ...(statementChanged ? { statement: draft.statement } : {}),
            ...(kindChanged ? { kind: draft.kind } : {}),
            ...(tagsChanged ? { tags } : {}),
          },
          o,
        ),
      (after) => {
        setDraft(null);
        onChanged(
          after,
          {
            message: "Memory saved.",
            undo: editUndo(api, before, after, { statementChanged, kindChanged, tagsChanged }),
          },
          editButtonId(after.id),
        );
        onClosed?.();
      },
    );
  };

  return {
    draft,
    setDraft,
    moved,
    invalid,
    reloadError,
    busy,
    problem,
    start,
    close,
    submit,
    reload,
  };
}
