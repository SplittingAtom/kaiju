"use client";

/**
 * Four or more of a conversation's files and artifacts as one stack on one line (KOBE-1225): sheets
 * lying on each other with the count, and a popup listing them, newest first. A mouse opens it by
 * hovering (it stays while the pointer is on the stack or in the popup, and leaves the focus
 * where it is); a click, a tap, Enter or Space opens it until dismissed, with the focus in the
 * list. The stack's size does not depend on the number of files, so the chat below never moves.
 */
import { FileIcon, LayersIcon } from "lucide-react";
import { Popover } from "radix-ui";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { stackLabel, type ConversationFile } from "../../lib/chat/conversation-files";
import { chatPortalContainer } from "../ui/chat-portal";

/** A pointer crossing the stack opens nothing; one leaving it has time to reach the popup. */
const OPEN_DELAY_MS = 120;
const CLOSE_DELAY_MS = 220;

const SHEET =
  "bg-background absolute h-3.5 w-2.5 rounded-[3px] border border-current transition-transform duration-150 motion-reduce:transition-none";

/** Three sheets, the back ones turned a little; they spread slightly under the pointer. */
function Sheets() {
  return (
    <span aria-hidden className="text-muted-foreground relative block h-4 w-5 shrink-0">
      <span
        className={`${SHEET} start-0 top-0 -rotate-12 group-hover/stack:-translate-x-0.5 motion-reduce:transform-none`}
      />
      <span
        className={`${SHEET} start-2 top-0 rotate-12 group-hover/stack:translate-x-0.5 motion-reduce:transform-none`}
      />
      <span className={`${SHEET} start-1 top-0.5`} />
    </span>
  );
}

function Row({
  item,
  open,
  onOpen,
}: {
  readonly item: ConversationFile;
  readonly open: boolean;
  readonly onOpen: () => void;
}) {
  const Icon = item.kind === "artifact" ? LayersIcon : FileIcon;
  return (
    <li>
      <button
        type="button"
        aria-label={`Open ${item.kind} ${item.title}`}
        aria-current={open ? "true" : undefined}
        title={item.title}
        className="hover:bg-muted focus-visible:bg-muted aria-[current]:bg-muted flex w-full border-0 bg-transparent items-start gap-2 rounded-md px-2 py-1.5 text-start pointer-coarse:py-2.5"
        onClick={onOpen}
      >
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm leading-snug wrap-anywhere">{item.name}</span>
          <span className="text-muted-foreground block text-xs leading-snug wrap-anywhere">
            {item.where}
          </span>
        </span>
        {open && <span className="mt-0.5 shrink-0 text-xs font-medium">Open</span>}
      </button>
    </li>
  );
}

/** Arrow keys, Home and End move between the rows (Tab does too). */
function moveInList(e: KeyboardEvent<HTMLUListElement>) {
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const to: Readonly<Record<string, number>> = {
    ArrowDown: Math.min(at + 1, rows.length - 1),
    ArrowUp: Math.max(at - 1, 0),
    Home: 0,
    End: rows.length - 1,
  };
  const next = to[e.key];
  if (next === undefined) return;
  e.preventDefault();
  rows[next]?.focus();
}

export function ArtifactStack({
  label,
  items,
  openId,
  onOpen,
}: {
  /** The popup's name. */
  readonly label: string;
  readonly items: readonly ConversationFile[];
  readonly openId: string | null;
  readonly onOpen: (item: ConversationFile) => void;
}) {
  /** `hover` closes when the pointer leaves; `held` stays until dismissed. */
  const [state, setState] = useState<"closed" | "hover" | "held">("closed");
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** Closing gives the focus back to the stack: only if the list had it and no file was opened. */
  const giveBack = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);

  const later = (ms: number, next: "closed" | "hover") => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState((prev) => (prev === "held" ? prev : next)), ms);
  };
  const onEnter = (e: PointerEvent) => {
    if (e.pointerType !== "touch") later(OPEN_DELAY_MS, "hover");
  };
  const onLeave = (e: PointerEvent) => {
    if (e.pointerType !== "touch") later(CLOSE_DELAY_MS, "closed");
  };
  const set = (next: "closed" | "held") => {
    clearTimeout(timer.current);
    setState(next);
  };
  const focusList = () => {
    const rows = list.current;
    (rows?.querySelector<HTMLElement>("[aria-current]") ?? rows?.querySelector("button"))?.focus();
  };

  return (
    <Popover.Root
      open={state !== "closed"}
      onOpenChange={(open) => {
        if (!open) set("closed");
      }}
    >
      <Popover.Trigger asChild>
        <button
          ref={trigger}
          type="button"
          className="group/stack hover:bg-muted data-[state=open]:bg-muted relative inline-flex h-[22px] max-w-full items-center gap-1.5 rounded-full border px-2 text-xs whitespace-nowrap tabular-nums after:absolute after:-inset-1.5 after:content-['']"
          onPointerEnter={onEnter}
          onPointerLeave={onLeave}
          onClick={(e) => {
            // Ours, not Radix's toggle: a click on a stack opened by hovering keeps it open.
            e.preventDefault();
            giveBack.current = true;
            set(state === "held" ? "closed" : "held");
            if (state === "hover") focusList();
          }}
        >
          <Sheets />
          <span className="truncate">{stackLabel(items)}</span>
        </button>
      </Popover.Trigger>
      <Popover.Portal container={chatPortalContainer()}>
        <Popover.Content
          data-kaiju-portal
          aria-label={label}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          className="bg-background text-foreground animate-in fade-in-0 z-50 flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-80 max-w-[calc(100vw-1rem)] flex-col rounded-lg border p-1 shadow-md duration-100 motion-reduce:animate-none"
          onPointerEnter={onEnter}
          onPointerLeave={onLeave}
          onFocusCapture={() => {
            // Someone working in the list by keyboard keeps it, wherever the pointer is.
            giveBack.current = true;
            set("held");
          }}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            giveBack.current = state === "held";
            if (state === "held") focusList();
          }}
          onCloseAutoFocus={(e) => {
            if (!giveBack.current) e.preventDefault();
          }}
        >
          <ul
            ref={list}
            className="m-0 min-h-0 list-none overflow-y-auto overscroll-contain p-0"
            onKeyDown={moveInList}
          >
            {items.map((item) => (
              <Row
                key={item.tabId}
                item={item}
                open={item.tabId === openId}
                onOpen={() => {
                  // The canvas returns the focus to what opened it: the stack, which stays.
                  trigger.current?.focus();
                  giveBack.current = false;
                  set("closed");
                  onOpen(item);
                }}
              />
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
