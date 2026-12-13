"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  /**
   * Opens the create form. `opener` is the control that was pressed (the + or the empty state's
   * button, `event.currentTarget`; `ListHeading` and `ListEmpty` pass it): focus goes back to it.
   */
  readonly create: (opener: HTMLElement | null) => void;
  /**
   * Opens an item's form (`opener`: its row's edit icon), or switches the details view to editing
   * (pass null: the original opener keeps focus on close).
   */
  readonly edit: (item: T, opener: HTMLElement | null) => void;
  /** Opens an item's details (`opener`: its name in the row). */
  readonly details: (item: T, opener: HTMLElement | null) => void;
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
  const remember = (trigger: HTMLElement | null) => {
    // A switch from details to editing keeps the original opener.
    if (trigger && !trigger.closest("[data-slot=console-side-panel]")) {
      opener.current = trigger;
    }
  };
  const create = useCallback((trigger: HTMLElement | null) => {
    remember(trigger);
    setView({ mode: "create" });
  }, []);
  const edit = useCallback((item: T, trigger: HTMLElement | null) => {
    remember(trigger);
    setView({ mode: "edit", item });
  }, []);
  const details = useCallback((item: T, trigger: HTMLElement | null) => {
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
 * The page's success notice for a list with an `EntityPanel` (KOBE-997 review): held back while
 * the panel is open and shown on the render after it closed, once the dialog has unmounted and
 * the page is no longer `aria-hidden`, so the page's live region announces it.
 */
export function usePanelNotice(open: boolean, notice: string | null): string | null {
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    setShown(open ? null : notice);
  }, [open, notice]);
  return shown;
}

interface PanelControls {
  /** A form in the panel was saved but the panel stays open: it no longer counts as unsaved. */
  readonly markSaved: (form?: HTMLFormElement | null) => void;
  /** Closes the panel the way Close does: asks first when there are unsaved edits. */
  readonly requestClose: () => void;
}

const PanelControlsContext = createContext<PanelControls | null>(null);

/**
 * Inside an `EntityPanel`: `markSaved(form)` after a save that keeps the panel open (a role
 * changed in a details view), `requestClose()` for a Cancel button. Outside one, both do nothing.
 */
export function useEntityPanelControls(): PanelControls {
  return useContext(PanelControlsContext) ?? NO_PANEL;
}

const NO_PANEL: PanelControls = { markSaved: () => undefined, requestClose: () => undefined };

/**
 * The side panel for creating, editing or showing one item of a list (KOBE-997, LP-1): it slides
 * in from the right over the list (`SidePanel`: named by its title, focus trapped, Escape and
 * Close close it, focus returns to the opener). On open, focus goes to the first field (create and
 * edit) or the title (`initialFocus="title"`, a details view). Edits not saved yet (any field
 * edited in it, or `useUnsavedChanges(true)` inside) make Escape, Close and a press outside ask
 * "Discard your changes?" first. A submit alone doesn't clear that (it may fail): the page closes
 * the panel on success (`close()`, no question; `usePanelNotice` announces the result) or calls
 * `markSaved` when it stays open, and shows errors inside it.
 */
export function EntityPanel({
  open,
  onOpenChange,
  title,
  description,
  returnFocus,
  initialFocus = "field",
  children,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The accessible name and heading ("Add a provider", "Edit Ollama", "Ollama"). */
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly returnFocus?: () => HTMLElement | null;
  /** `field` (the default) for a form, `title` for a details view. */
  readonly initialFocus?: "field" | "title";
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
  // The latest `change`, for a stable requestClose.
  const changeRef = useRef(change);
  changeRef.current = change;
  const controls = useMemo<PanelControls>(
    () => ({
      markSaved: (form) => {
        if (form) forms.current.delete(form);
        else forms.current.clear();
      },
      requestClose: () => changeRef.current(false),
    }),
    [],
  );
  return (
    <SidePanel
      open={open}
      onOpenChange={change}
      title={title}
      description={description}
      initialFocus={initialFocus}
      {...(returnFocus ? { returnFocus } : {})}
    >
      <div data-slot="console-entity-panel" onInputCapture={onEdit} onChangeCapture={onEdit}>
        <PanelControlsContext.Provider value={controls}>
          <UnsavedChangesScope report={report}>{children}</UnsavedChangesScope>
        </PanelControlsContext.Provider>
      </div>
      {confirmDialog}
    </SidePanel>
  );
}
