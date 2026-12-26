"use client";

import {
  SEMANTIC_MEMORY_NEAR_FULL_RATIO,
  SEMANTIC_MEMORY_PINS_MAX,
  SEMANTIC_MEMORY_SCOPE_LABELS,
} from "@kaiju/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { ApiError } from "../../lib/api/client";
import { appendPage, listedItems, placeItem, type ScopeLists } from "../../lib/memory/item-lists";
import {
  createMemoryItemsApi,
  describeItemError,
  type MemoryItem,
  type MemoryItemList,
  type MemoryItemsApi,
} from "../../lib/memory/items-api";
import { ErrorNotice } from "../admin/error-notice";
import { Button, EntityPanel, ListEmpty, ListSection, Notice, useEntityPanel } from "../ui/console";
import { AddMemory } from "./add-memory";
import { CheckProblem, itemAnchor, useCheckedSave } from "./item-checks";
import { ItemEditPanel } from "./item-edit-panel";
import { ItemRow, type Done, type FocusAfter } from "./item-row";
import { OpenedMemory } from "./opened-memory";
import { useSettleReport } from "../ui/settle-gate";

type MyScope = "user" | "portable";

/** The Me editor's groups; titles from the one scope label map (KOBE-384 review H1). */
const GROUPS: readonly { readonly scope: MyScope; readonly description: string }[] = [
  { scope: "user", description: "Only you and your agents in this workspace read these." },
  {
    scope: "portable",
    description: "Your preferences, used in every workspace you belong to.",
  },
];

const headingOf = (scope: MyScope) => `memories-${scope}`;
const archiveHeadingOf = (scope: MyScope) => `memories-${scope}-archived`;

const worded = (error: ApiError): ApiError => ({ ...error, message: describeItemError(error) });

type ListsState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly error: ApiError }
  | { readonly status: "ready"; readonly lists: ScopeLists };

/**
 * One group's lists: pinned first (their own request, so the "n of 10" count is exact), then the
 * rest page by page, and the archive once opened. Server answers are placed in the lists.
 */
function useScopeLists(api: MemoryItemsApi, scope: MyScope) {
  const [state, setState] = useState<ListsState>({ status: "loading" });
  const [pageError, setPageError] = useState<ApiError | null>(null);
  useSettleReport(state.status !== "loading");

  const load = useCallback(async () => {
    const [pinned, others] = await Promise.all([
      api.list({ scope, status: "active", pinned: true }),
      api.list({ scope, status: "active", pinned: false }),
    ]);
    if (!pinned.ok) return setState({ status: "error", error: worded(pinned.error) });
    if (!others.ok) return setState({ status: "error", error: worded(others.error) });
    setState((prev) => ({
      status: "ready",
      lists: {
        pinned: pinned.data.items,
        others: { items: others.data.items, nextCursor: others.data.nextCursor },
        archived: prev.status === "ready" ? prev.lists.archived : null,
        usage: others.data.usage,
      },
    }));
  }, [api, scope]);

  useEffect(() => {
    void load();
  }, [load]);

  const update = (fn: (lists: ScopeLists) => ScopeLists) =>
    setState((prev) => (prev.status === "ready" ? { ...prev, lists: fn(prev.lists) } : prev));

  const fetchPage = async (archived: boolean, cursor: string | null) => {
    setPageError(null);
    const res = await api.list({
      scope,
      status: archived ? "archived" : "active",
      cursor,
      ...(archived ? {} : { pinned: false }),
    });
    if (!res.ok) {
      setPageError(worded(res.error));
      return null;
    }
    return res.data;
  };

  const more = async (archived: boolean) => {
    if (state.status !== "ready") return;
    const page = archived ? state.lists.archived : state.lists.others;
    if (!page?.nextCursor) return;
    const next = await fetchPage(archived, page.nextCursor);
    if (next)
      update((l) =>
        archived
          ? { ...l, archived: appendPage(l.archived ?? { items: [], nextCursor: null }, next) }
          : { ...l, others: appendPage(l.others, next) },
      );
  };

  const openArchive = async () => {
    const first = await fetchPage(true, null);
    if (first)
      update((l) => ({ ...l, archived: { items: first.items, nextCursor: first.nextCursor } }));
  };

  const place = (item: MemoryItem) => update((l) => placeItem(l, item));

  return { state, pageError, load, more, openArchive, place };
}

type Lists = ReturnType<typeof useScopeLists>;

/**
 * The Memories tab (KOBE-384; SM5, SM6, SM21): your memories **Only in this workspace** and in
 * **All my workspaces**, with add, edit, archive, restore, pin and tags. Every save runs the
 * KOBE-379 checks and shows their warnings inline (Save anyway), every change can be undone,
 * each group says when it is 80% full or full, and focus stays on what you were working on. A
 * memory linked from a conversation (`?item=`, KOBE-399) is shown first (`OpenedMemory`). Add a
 * memory (KOBE-999) and a row's Edit (KOBE-1006) open in one side panel; a save there is
 * announced once the panel has closed, and focus goes back to what opened it.
 */
export function MyMemories({ teamId }: { readonly teamId: string }) {
  const api = useMemo(() => createMemoryItemsApi(teamId), [teamId]);
  const user = useScopeLists(api, "user");
  const portable = useScopeLists(api, "portable");
  const listsOf = (scope: string): Lists => (scope === "portable" ? portable : user);
  const [done, setDone] = useState<{ readonly n: number; readonly done: Done } | null>(null);
  const [focus, setFocus] = useState<{ scope: MyScope; target: FocusAfter } | null>(null);
  /** The last item an Undo brought back (the opened memory shows it too, KOBE-399). */
  const [undone, setUndone] = useState<MemoryItem | null>(null);
  const panel = useAddPanel();
  const [savedDone, setSavedDone] = useState<Done | null>(null);
  useEffect(() => {
    if (panel.open || savedDone === null) return;
    setDone((prev) => ({ n: (prev?.n ?? 0) + 1, done: savedDone }));
    setSavedDone(null);
  }, [panel.open, savedDone]);

  useEffect(() => {
    if (focus === null) return;
    const byId = (id: string) => document.getElementById(id);
    const group = byId(headingOf(focus.scope));
    const el =
      focus.target === "group"
        ? group
        : focus.target === "archive"
          ? (byId(archiveHeadingOf(focus.scope)) ?? group)
          : (byId(focus.target) ?? group);
    el?.focus();
    setFocus(null);
  }, [focus, user.state, portable.state]);

  const known = useMemo(() => {
    const map = new Map<string, MemoryItem>();
    for (const s of [user.state, portable.state])
      if (s.status === "ready") for (const i of listedItems(s.lists)) map.set(i.id, i);
    return map;
  }, [user.state, portable.state]);

  /** Saved in the panel: announced once it has closed and the page is no longer aria-hidden. */
  const savedInPanel = (item: MemoryItem, d: Done) => {
    listsOf(item.scope).place(item);
    setSavedDone(d);
  };
  // The list's current copy, so a save meanwhile shows beside the draft.
  const editing =
    panel.view?.mode === "edit" ? (known.get(panel.view.item.id) ?? panel.view.item) : null;

  const reloadAll = () => {
    void user.load();
    void portable.load();
  };

  const changed = (item: MemoryItem, d: Done, target: FocusAfter) => {
    listsOf(item.scope).place(item);
    setDone((prev) => ({ n: (prev?.n ?? 0) + 1, done: d }));
    setFocus({ scope: item.scope === "portable" ? "portable" : "user", target });
  };

  return (
    <>
      <p className="m-0 mb-4 text-console-muted">
        Short statements Kaiju knows about you, given to your agents at the start of each run.
        Nothing here is ever deleted: archive what you no longer want used.
      </p>
      {/* On the page from the start, so the change's message is announced when it appears. */}
      <div role="status">
        {done && (
          <UndoBar
            key={done.n}
            done={done.done}
            known={known}
            onUndone={(item) => {
              setUndone(item);
              if (item.scope === "user" || item.scope === "portable")
                listsOf(item.scope).place(item);
              setFocus({
                scope: item.scope === "portable" ? "portable" : "user",
                target: item.status === "active" ? itemAnchor(item.id) : "group",
              });
            }}
          />
        )}
      </div>
      <OpenedMemory
        api={api}
        known={known}
        undone={undone}
        onEdit={panel.edit}
        onChanged={(item, d) => {
          if (item.scope === "user" || item.scope === "portable") listsOf(item.scope).place(item);
          setDone((prev) => ({ n: (prev?.n ?? 0) + 1, done: d }));
        }}
      />
      {GROUPS.map((g) => (
        <ScopeGroup
          key={g.scope}
          {...g}
          api={api}
          lists={listsOf(g.scope)}
          known={known}
          onChanged={changed}
          onEdit={panel.edit}
          onAdd={(opener) => panel.create(opener, g.scope === "portable")}
          addRef={g.scope === "user" ? panel.addRef : panel.portableAddRef}
        />
      ))}
      <EntityPanel
        open={panel.open}
        onOpenChange={panel.onOpenChange}
        returnFocus={panel.focusBack}
        title={editing ? "Edit memory" : "Add a memory"}
        description={
          editing ? undefined : "A short statement for your agents. Kaiju checks it before saving."
        }
      >
        {panel.view?.mode === "create" && (
          <AddMemory
            api={api}
            known={known}
            everywhere={panel.everywhere}
            onSaved={(item, d) => {
              savedInPanel(item, d);
              panel.close();
            }}
            onReload={reloadAll}
          />
        )}
        {editing && (
          <ItemEditPanel
            key={editing.id}
            item={editing}
            api={api}
            known={known}
            onChanged={(item, d) => savedInPanel(item, d)}
            onRefreshed={(item) => listsOf(item.scope).place(item)}
            onClose={panel.close}
          />
        )}
      </EntityPanel>
    </>
  );
}

/**
 * The side panel (KOBE-999): Add a memory for both lists, the All my workspaces list's + starting
 * with Use in all my workspaces ticked; and a row's Edit (KOBE-1006), which returns focus to it.
 */
function useAddPanel() {
  const panel = useEntityPanel<MemoryItem>();
  const [everywhere, setEverywhere] = useState(false);
  const portableAddRef = useRef<HTMLButtonElement | null>(null);
  const { create, returnFocus, addRef } = panel;
  return {
    ...panel,
    everywhere,
    portableAddRef,
    /** As `returnFocus`, falling back to the + of the list the panel was opened from. */
    focusBack: () => {
      const target = returnFocus();
      return everywhere && target === addRef.current ? (portableAddRef.current ?? target) : target;
    },
    create: (opener: HTMLElement | null, portable: boolean) => {
      setEverywhere(portable);
      create(opener);
    },
  };
}

/**
 * The last change, announced, with Undo (itself checked: an undo can meet a warning too). Keyed by
 * the change, so a new change clears an old Undo's warning. An Undo the item outran (version
 * conflict) is withdrawn.
 */
export function UndoBar({
  done,
  known,
  onUndone,
}: {
  readonly done: Done;
  readonly known: ReadonlyMap<string, MemoryItem>;
  readonly onUndone: (item: MemoryItem) => void;
}) {
  const { busy, problem, save, clear } = useCheckedSave();
  const [undone, setUndone] = useState(false);
  const stale = problem?.error.code === "memory_version_conflict";
  const undo = done.undo;
  return (
    <>
      <Notice
        tone="success"
        actions={
          !undone && !stale && undo ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                clear();
                void save(undo, (item) => {
                  setUndone(true);
                  onUndone(item);
                });
              }}
            >
              Undo
            </Button>
          ) : undefined
        }
      >
        <p>{undone ? "Undone." : done.message}</p>
      </Notice>
      {stale ? (
        <Notice tone="warn">
          <p>This change can no longer be undone: the memory changed since.</p>
        </Notice>
      ) : (
        problem &&
        !undone && (
          <CheckProblem problem={problem} known={known} busy={busy} onReload={() => undefined} />
        )
      )}
    </>
  );
}

/** How full a group is: a notice from 80% (SM21, KOBE-645's threshold), another when full. */
export function UsageNotice({ usage }: { readonly usage: MemoryItemList["usage"] }) {
  if (usage.count >= usage.max)
    return (
      <Notice tone="warn" title="Full">
        <p>
          {usage.count} of {usage.max} memories. Archive one before adding another.
        </p>
      </Notice>
    );
  if (usage.count >= Math.ceil(usage.max * SEMANTIC_MEMORY_NEAR_FULL_RATIO))
    return (
      <Notice tone="info" title="Nearly full">
        <p>
          {usage.count} of {usage.max} memories used. Archive what you no longer need.
        </p>
      </Notice>
    );
  return null;
}

function ScopeGroup({
  scope,
  description,
  api,
  lists,
  known,
  onChanged,
  onEdit,
  onAdd,
  addRef,
}: {
  readonly scope: MyScope;
  readonly description: string;
  readonly api: MemoryItemsApi;
  readonly lists: Lists;
  readonly known: ReadonlyMap<string, MemoryItem>;
  readonly onChanged: (item: MemoryItem, done: Done, focus: FocusAfter) => void;
  /** Opens a row's memory in the side panel to edit it (KOBE-1006). */
  readonly onEdit: (item: MemoryItem, trigger: HTMLElement) => void;
  /** Opens Add a memory (KOBE-999), for this list. */
  readonly onAdd: (opener: HTMLElement) => void;
  readonly addRef?: RefObject<HTMLButtonElement | null> | undefined;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const title = SEMANTIC_MEMORY_SCOPE_LABELS[scope];
  const addLabel = scope === "portable" ? "Add a memory for all my workspaces" : "Add a memory";
  const archiveId = `${archiveHeadingOf(scope)}-region`;
  const { state } = lists;
  const row = (item: MemoryItem) => (
    <ItemRow
      key={item.id}
      item={item}
      api={api}
      known={known}
      onChanged={onChanged}
      onRefreshed={lists.place}
      onEdit={onEdit}
    />
  );
  return (
    <ListSection
      id={headingOf(scope)}
      title={title}
      count={
        state.status === "ready"
          ? `${state.lists.pinned.length + state.lists.others.items.length}${state.lists.others.nextCursor ? "+" : ""}`
          : null
      }
      addLabel={addLabel}
      onAdd={onAdd}
      addRef={addRef}
      description={description}
    >
      {state.status === "loading" && <p role="status">Loading memories…</p>}
      {state.status === "error" && <ErrorNotice error={state.error} />}
      {state.status === "ready" && (
        <>
          <UsageNotice usage={state.lists.usage} />
          {state.lists.pinned.length + state.lists.others.items.length === 0 ? (
            <ListEmpty title="No memories here yet." addLabel={addLabel} onAdd={onAdd}>
              {scope === "portable"
                ? "Add a preference to use in every workspace you belong to."
                : "Add one, or ask your agent to remember something."}
            </ListEmpty>
          ) : (
            <>
              <p className="m-0 mb-2 text-sm text-console-muted">
                {state.lists.pinned.length} of {SEMANTIC_MEMORY_PINS_MAX} pinned. Pinned memories
                are listed first and always given to your agents.
              </p>
              <ul aria-label={title} className="m-0 flex list-none flex-col gap-2 p-0">
                {state.lists.pinned.map(row)}
                {state.lists.others.items.map(row)}
              </ul>
              {state.lists.others.nextCursor && (
                <Button className="mt-2" size="sm" onClick={() => void lists.more(false)}>
                  Show more ({title})
                </Button>
              )}
            </>
          )}
          {lists.pageError && <ErrorNotice error={lists.pageError} />}
          <div className="mt-3">
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={showArchived}
              aria-controls={archiveId}
              onClick={() => {
                if (!showArchived && state.lists.archived === null) void lists.openArchive();
                setShowArchived((v) => !v);
              }}
            >
              {showArchived ? `Hide archived (${title})` : `Show archived (${title})`}
            </Button>
          </div>
          <div id={archiveId} hidden={!showArchived}>
            {showArchived && (
              <>
                <h3
                  id={archiveHeadingOf(scope)}
                  tabIndex={-1}
                  className="m-0 mt-3 text-base font-semibold focus:outline-none"
                >
                  Archived
                </h3>
                {state.lists.archived === null ? (
                  <p role="status">Loading archived memories…</p>
                ) : state.lists.archived.items.length === 0 ? (
                  <p className="text-sm text-console-muted">Nothing archived.</p>
                ) : (
                  <>
                    <ul
                      aria-label={`Archived: ${title}`}
                      className="m-0 mt-2 flex list-none flex-col gap-2 p-0"
                    >
                      {state.lists.archived.items.map(row)}
                    </ul>
                    {state.lists.archived.nextCursor && (
                      <Button className="mt-2" size="sm" onClick={() => void lists.more(true)}>
                        Show more archived ({title})
                      </Button>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        </>
      )}
    </ListSection>
  );
}
