import { createEvent, fireEvent } from "@testing-library/react";

/**
 * Drag and drop for tests, with the events a browser sends and in its order (checked in Chromium):
 *
 * - onto another element: `dragenter` there, `dragleave` on the one before (its `relatedTarget` the
 *   new one), then `dragover`;
 * - let go where the last `dragover` was taken (prevented, `dropEffect` not "none"): `drop`, `dragend`;
 * - let go anywhere else: `dragleave` without a `relatedTarget`, `dragend`, and never a `drop`;
 * - out of the window: `dragleave` without a `relatedTarget`, and `dragend` at a point outside.
 */
export interface TestTransfer {
  readonly types: readonly string[];
  setData(type: string, value: string): void;
  getData(type: string): string;
  effectAllowed: string;
  dropEffect: string;
  readonly files: readonly File[];
  readonly items: readonly unknown[];
}

/** What a drag carries: `files` from the computer, `data` by type, and what `dragstart` adds. */
export function transfer({
  files = [],
  data = {},
}: {
  readonly files?: readonly File[];
  readonly data?: Readonly<Record<string, string>>;
} = {}): TestTransfer {
  const held = new Map(Object.entries(data));
  return {
    get types() {
      return [...(files.length > 0 ? ["Files"] : []), ...held.keys()];
    },
    setData: (type, value) => void held.set(type, value),
    getData: (type) => held.get(type) ?? "",
    effectAllowed: "all",
    dropEffect: "none",
    files,
    items: files.map((f) => ({ kind: "file", getAsFile: () => f, webkitGetAsEntry: () => null })),
  };
}

export interface TestDrag {
  readonly dataTransfer: TestTransfer;
  /** The pointer moves onto `to`; answers whether a drop there would be taken. */
  over(to: HTMLElement): boolean;
  /** The pointer moves into a frame, which takes the events that follow. */
  leaveInto(frame: HTMLIFrameElement): void;
  /** The pointer moves out of the window. */
  leaveWindow(): void;
  /** The button is released; answers whether a `drop` was sent. */
  letGo(): boolean;
}

type DragEventName = "dragEnter" | "dragOver" | "dragLeave" | "drop" | "dragEnd";

/** Sends one event; happy-dom's drag events know neither `relatedTarget` nor the point. */
function send(
  name: DragEventName,
  to: HTMLElement,
  dataTransfer: TestTransfer,
  more: {
    readonly relatedTarget?: HTMLElement | null;
    readonly at?: readonly [number, number];
  } = {},
): { readonly prevented: boolean; readonly dropEffect: string | undefined } {
  const event = createEvent[name](to, { dataTransfer }) as DragEvent;
  const [clientX, clientY] = more.at ?? INSIDE;
  for (const [key, value] of Object.entries({
    relatedTarget: more.relatedTarget ?? null,
    clientX,
    clientY,
  })) {
    Object.defineProperty(event, key, { value });
  }
  const prevented = !fireEvent(to, event);
  return { prevented, dropEffect: event.dataTransfer?.dropEffect };
}

const INSIDE = [60, 45] as const;
const OUTSIDE = [-50, 45] as const;

/** Starts dragging `from`, or something from outside the page (null: no `dragstart`, no `dragend`). */
export function startDrag(from: HTMLElement | null, dataTransfer = transfer()): TestDrag {
  let at: HTMLElement | null = null;
  let taken = false;
  let point: readonly [number, number] = INSIDE;
  if (from) fireEvent.dragStart(from, { dataTransfer });
  return {
    dataTransfer,
    over(to) {
      if (to !== at) {
        send("dragEnter", to, dataTransfer, { relatedTarget: at });
        if (at) send("dragLeave", at, dataTransfer, { relatedTarget: to });
      }
      at = to;
      point = INSIDE;
      // The browser proposes an effect before each dragover; the handler may change it.
      dataTransfer.dropEffect = "copy";
      const { prevented, dropEffect } = send("dragOver", to, dataTransfer);
      taken = prevented && dropEffect !== "none";
      return taken;
    },
    leaveInto(frame) {
      if (at) send("dragLeave", at, dataTransfer, { relatedTarget: frame });
      at = null;
      taken = false;
    },
    leaveWindow() {
      if (at) send("dragLeave", at, dataTransfer);
      at = null;
      taken = false;
      point = OUTSIDE;
    },
    letGo() {
      if (at) send(taken ? "drop" : "dragLeave", at, dataTransfer);
      if (from) send("dragEnd", from, dataTransfer, { at: point });
      return taken;
    },
  };
}

/** Drags `from` onto `to` and lets go there; answers whether it was taken. */
export function drag(
  from: HTMLElement | null,
  to: HTMLElement,
  dataTransfer?: TestTransfer,
): boolean {
  const moving = startDrag(from, dataTransfer);
  moving.over(to);
  return moving.letGo();
}
