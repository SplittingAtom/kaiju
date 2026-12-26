import { createElement } from "react";
import { toast as sonner } from "sonner";
import { ToastCard, type ToastKind } from "./toast-card";

/**
 * Kaiju's toasts (KOBE-1115): the one way components show a transient notice. Sonner renders them
 * (one `<KaijuToaster/>` in the app shell, `components/shell/kaiju-toaster.tsx`); this wrapper
 * gives them Kaiju's defaults (TS-3, Chris 2026-12-24): a plain confirmation stays 4 s, one with
 * an action (Undo, Review now) 8 s, an error until it is closed. Every toast pauses while the
 * pointer is on it or the keyboard focus is in it (WCAG 2.2.1) and gets its full time again
 * afterwards; Escape closes it. A toast with an `id` replaces the one already shown with that id
 * (TS-4: same-id toasts never stack).
 */

export type { ToastKind } from "./toast-card";

/** TS-3: how long a toast stays (ms). */
export const TOAST_MS = { plain: 4_000, action: 8_000 } as const;

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface ToastInput {
  /** Same id, same toast: a new one replaces it instead of stacking (TS-4). */
  readonly id?: string;
  /** A second, quieter line. */
  readonly description?: string;
  /** One button (Undo, Review now); clicking it runs it and closes the toast. */
  readonly action?: ToastAction;
  /** Overrides the TS-3 default (ms); Infinity stays until closed. */
  readonly duration?: number;
  /** Fades over this long after `duration` (the memory toast's 5 s); none under reduced motion. */
  readonly fadeMs?: number;
  /** `data-testid` on the toast (browser specs). */
  readonly testId?: string;
  /** The toast is gone: timed out, closed or replaced by a dismiss. */
  readonly onClose?: () => void;
}

/** TS-3: the default for a kind; an action lengthens a plain toast, an error waits to be closed. */
export function durationFor(kind: ToastKind, input: ToastInput = {}): number {
  if (input.duration !== undefined) return input.duration;
  if (kind === "error") return Infinity;
  return input.action ? TOAST_MS.action : TOAST_MS.plain;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.(REDUCED_MOTION).matches === true;
}

interface Entry {
  readonly kind: ToastKind;
  readonly title: string;
  readonly input: ToastInput;
  /** Visible time, then the fade (0 when there is none). */
  readonly visibleMs: number;
  readonly fadeMs: number;
  readonly hovered: boolean;
  readonly focused: boolean;
  /** Where the keyboard focus was before it entered the toast: it goes back there on close. */
  readonly returnTo: HTMLElement | null;
}

const entries = new Map<string, Entry>();
const shownListeners = new Set<() => void>();
let counter = 0;

function render(id: string, entry: Entry, held: boolean): void {
  const duration = held ? Infinity : entry.visibleMs + entry.fadeMs;
  sonner.custom(
    () =>
      createElement(ToastCard, {
        id,
        kind: entry.kind,
        title: entry.title,
        description: entry.input.description,
        actionLabel: entry.input.action?.label,
        onAction: () => runAction(id),
        onClose: () => closeToast(id, true),
        onHover: (on: boolean) => setHeld(id, "hovered", on),
        visibleMs: entry.visibleMs,
        fadeMs: held ? 0 : entry.fadeMs,
      }),
    {
      id,
      duration,
      unstyled: true,
      ...(entry.input.testId === undefined ? {} : { testId: entry.input.testId }),
      onAutoClose: () => forget(id),
      onDismiss: () => forget(id),
    },
  );
}

function forget(id: string): void {
  const entry = entries.get(id);
  if (!entry) return;
  entries.delete(id);
  entry.input.onClose?.();
}

/** Shows a toast; returns its id. */
export function showToast(kind: ToastKind, title: string, input: ToastInput = {}): string {
  const id = input.id ?? `kaiju-toast-${++counter}`;
  const duration = durationFor(kind, input);
  const fadeMs =
    input.fadeMs !== undefined && Number.isFinite(duration) && !reducedMotion() ? input.fadeMs : 0;
  const entry: Entry = {
    kind,
    title,
    input,
    visibleMs: duration,
    fadeMs,
    hovered: false,
    focused: false,
    returnTo: null,
  };
  entries.set(id, entry);
  render(id, entry, false);
  for (const on of shownListeners) on();
  return id;
}

/** Hover or focus holds the toast (no timer, no fade); when both end it gets its full time. */
function setHeld(id: string, why: "hovered" | "focused", on: boolean): void {
  const entry = entries.get(id);
  if (!entry) return;
  const next = { ...entry, [why]: on };
  entries.set(id, next);
  const before = entry.hovered || entry.focused;
  const after = next.hovered || next.focused;
  if (before !== after) render(id, next, after);
}

function runAction(id: string): void {
  const entry = entries.get(id);
  entry?.input.action?.onClick();
  closeToast(id, true);
}

function focusBack(entry: Entry | undefined): void {
  const target =
    entry?.returnTo?.isConnected === true
      ? entry.returnTo
      : document.getElementById("kaiju-composer");
  target?.focus({ preventScroll: true });
}

/** Closes a toast; with `restoreFocus`, focus inside it goes back where it came from. */
function closeToast(id: string, restoreFocus: boolean): void {
  const entry = entries.get(id);
  const inside =
    typeof document !== "undefined" && document.activeElement?.closest(toastSelector(id)) != null;
  // Gone from the registry first: the focus leaving it must not show it again.
  forget(id);
  sonner.dismiss(id);
  if (restoreFocus && inside) focusBack(entry);
}

const toastSelector = (id: string) => `[data-kaiju-toast-id="${CSS.escape(id)}"]`;

/** The toast (card id) an element is in, if any: the card itself or sonner's item around it. */
function toastIdOf(el: Element | null): string | null {
  const item = el?.closest("[data-sonner-toast]");
  const card = item?.querySelector<HTMLElement>("[data-kaiju-toast-id]");
  return card?.dataset.kaijuToastId ?? null;
}

/**
 * The keyboard side (the toaster calls it once): focus in a toast holds it, leaving releases it,
 * Escape closes the focused toast and returns the focus. Returns the unbind.
 */
export function bindToastKeyboard(doc: Document): () => void {
  const focusIn = (e: FocusEvent) => {
    const id = toastIdOf(e.target as Element | null);
    if (id === null) return;
    const entry = entries.get(id);
    const from = e.relatedTarget as HTMLElement | null;
    if (entry && !entry.focused && from?.closest?.("[data-sonner-toaster]") == null)
      entries.set(id, { ...entry, returnTo: from });
    setHeld(id, "focused", true);
  };
  const focusOut = (e: FocusEvent) => {
    const id = toastIdOf(e.target as Element | null);
    if (id === null || toastIdOf(e.relatedTarget as Element | null) === id) return;
    setHeld(id, "focused", false);
  };
  const keyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    const id = toastIdOf(doc.activeElement);
    if (id === null) return;
    e.stopPropagation();
    e.preventDefault();
    closeToast(id, true);
  };
  doc.addEventListener("focusin", focusIn);
  doc.addEventListener("focusout", focusOut);
  doc.addEventListener("keydown", keyDown, true);
  return () => {
    doc.removeEventListener("focusin", focusIn);
    doc.removeEventListener("focusout", focusOut);
    doc.removeEventListener("keydown", keyDown, true);
  };
}

/** Calls `on` whenever a toast is shown (the toaster places itself again). */
export function onToastShown(on: () => void): () => void {
  shownListeners.add(on);
  return () => shownListeners.delete(on);
}

/** Components call these (`toast.success("Copied.")`). */
export const toast = {
  success: (title: string, input?: ToastInput) => showToast("success", title, input),
  info: (title: string, input?: ToastInput) => showToast("info", title, input),
  warning: (title: string, input?: ToastInput) => showToast("warning", title, input),
  error: (title: string, input?: ToastInput) => showToast("error", title, input),
  /** Closes one toast, or every toast without an id. */
  dismiss: (id?: string) => {
    if (id === undefined) {
      sonner.dismiss();
      for (const key of [...entries.keys()]) forget(key);
    } else closeToast(id, false);
  },
};
