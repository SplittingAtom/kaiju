"use client";

import {
  useCallback,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useConfirm } from "./confirm-dialog";
import { focusable } from "./focus-return";
import { UnsavedChangesScope } from "./panel-content";
import { SidePanel } from "./side-panel";

/** What the panel shows: a new item's form, an item's form, or an item's details (LP-5). */
export type EntityPanelView<T> =
  | { readonly mode: "create" }
  | { readonly mode: "edit"; readonly item: T }
  | { readonly mode: "details"; readonly item: T };

export interface EntityPanelState<T> {
  /** The open view, or null when the panel is closed. */
  readonly view: EntityPanelView<T> | null;
  readonly open: boolean;
  /** Opens the create form; `trigger` (the + or the empty state's button) gets focus back. */
  readonly create: (trigger?: EventTarget | null) => void;
  /** Opens an item's form (its row's edit icon), or switches the details view to editing. */
  readonly edit: (item: T, trigger?: EventTarget | null) => void;
  /** Opens an item's details (its name in the row). */
  readonly details: (item: T, trigger?: EventTarget | null) => void;
  readonly close: () => void;
  /** For `EntityPanel`'s `onOpenChange`. */
  readonly onOpenChange: (open: boolean) => void;
  /** For `ListHeading`'s `addRef`: focus falls back to the + when the opener is gone. */
  readonly addRef: RefObject<HTMLButtonElement | null>;
  /** Where focus goes on close: the opener while it can take focus, else the +. */
  readonly returnFocus: () => HTMLElement | null;
}

/**
 * The state of a list's create/edit/details panel (KOBE-997, LP-1): which view is open and which
 * control opened it, so focus goes back there when the panel closes (or to the list's + when that
 * control has gone, after a removal or when the first item replaced the empty state).
 */
export function useEntityPanel<T>(): EntityPanelState<T> {
  const [view, setView] = useState<EntityPanelView<T> | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const remember = (trigger: EventTarget | null | undefined) => {
    // A switch from details to editing keeps the original opener.
    if (trigger instanceof HTMLElement && !trigger.closest("[data-slot=console-side-panel]")) {
      opener.current = trigger;
    }
  };
  const create = useCallback((trigger?: EventTarget | null) => {
    remember(trigger);
    setView({ mode: "create" });
  }, []);
  const edit = useCallback((item: T, trigger?: EventTarget | null) => {
    remember(trigger);
    setView({ mode: "edit", item });
  }, []);
  const details = useCallback((item: T, trigger?: EventTarget | null) => {
    remember(trigger);
    setView({ mode: "details", item });
  }, []);
  const close = useCallback(() => setView(null), []);
  const onOpenChange = useCallback((open: boolean) => {
    if (!open) setView(null);
  }, []);
  const returnFocus = useCallback(() => {
    const from = opener.current;
    if (from && focusable(from)) return from;
    return addRef.current;
  }, []);
  return {
    view,
    open: view !== null,
    create,
    edit,
    details,
    close,
    onOpenChange,
    addRef,
    returnFocus,
  };
}

/**
 * The side panel for creating, editing or showing one item of a list (KOBE-997, LP-1): it slides
 * in from the right over the list (`SidePanel`: named by its title, focus trapped, Escape and
 * Close close it, focus returns to the opener). Edits not saved yet (any field edited in it, or
 * `useUnsavedChanges(true)` inside) make Escape, Close and a press outside ask "Discard your
 * changes?" first; a submitted form no longer counts. The page closes it on success (the page's
 * status line announces the result) and shows errors inside it.
 */
export function EntityPanel({
  open,
  onOpenChange,
  title,
  description,
  returnFocus,
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The accessible name and heading ("Add a provider", "Edit Ollama", "Ollama"). */
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly returnFocus?: () => HTMLElement | null;
  readonly children: ReactNode;
}) {
  const [confirm, confirmDialog] = useConfirm();
  const forms = useRef(new Set<HTMLFormElement>());
  const reported = useRef(new Set<string>());
  const [lastOpen, setLastOpen] = useState(open);
  if (lastOpen !== open) {
    setLastOpen(open);
    if (open) {
      forms.current.clear();
      reported.current.clear();
    }
  }
  const report = useCallback((id: string, dirty: boolean) => {
    if (dirty) reported.current.add(id);
    else reported.current.delete(id);
  }, []);
  const unsaved = () =>
    reported.current.size > 0 || [...forms.current].some((form) => form.isConnected);
  const change = (next: boolean) => {
    if (next || !unsaved()) {
      onOpenChange(next);
      return;
    }
    void confirm({
      title: "Discard your changes?",
      description: "Your edits in this panel are not saved yet.",
      confirmLabel: "Discard and close",
      cancelLabel: "Keep editing",
    }).then((yes) => {
      if (!yes) return;
      forms.current.clear();
      reported.current.clear();
      onOpenChange(false);
    });
  };
  const onEdit = (e: FormEvent) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    if (target instanceof HTMLInputElement && target.type === "search") return;
    const form = target.closest("form");
    if (form) forms.current.add(form);
  };
  const onSubmit = (e: FormEvent) => {
    if (e.target instanceof HTMLFormElement) forms.current.delete(e.target);
  };
  return (
    <SidePanel
      open={open}
      onOpenChange={change}
      title={title}
      description={description}
      {...(returnFocus ? { returnFocus } : {})}
    >
      <div
        data-slot="console-entity-panel"
        onInputCapture={onEdit}
        onChangeCapture={onEdit}
        onSubmitCapture={onSubmit}
      >
        <UnsavedChangesScope report={report}>{children}</UnsavedChangesScope>
      </div>
      {confirmDialog}
    </SidePanel>
  );
}
