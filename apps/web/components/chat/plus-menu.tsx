"use client";

import { PaperclipIcon } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useState } from "react";
import { useThreadContextPercent } from "../shell/context-gauge";
import { IconAction } from "../shell/icon-action";
import { chatPortalContainer } from "../ui/chat-portal";
import { ConnectorsSubmenu } from "./plus-connectors";
import {
  MemorySubmenu,
  PlusFace,
  plusIndicator,
  useLearnBindings,
  useLearnNudge,
} from "./plus-learn";
import { PLUS_CONTENT, PLUS_ITEM } from "./plus-menu-styles";
import { SkillsSubmenu } from "./plus-skills";
import { useLearn, type Learn } from "./use-learn";

/** A Learn notice beside the + button: started, refused with the reason, or finished. */
function LearnNotice({ learn }: { readonly learn: Learn }) {
  const { text, n } = learn.notice;
  return (
    <span
      role="status"
      data-kaiju-learn-notice=""
      className={
        text === ""
          ? "sr-only"
          : "bg-background text-foreground absolute bottom-full start-0 z-30 mb-2 w-max max-w-[min(20rem,calc(100vw-2rem))] rounded-md border px-2 py-1 text-xs whitespace-normal shadow-md"
      }
    >
      {text}
      {n % 2 === 1 && text !== "" ? "\u00a0" : ""}
    </span>
  );
}

/**
 * The composer's + menu (KOBE-451): everything that adds to a message under one button, opening
 * upward. Attach files (drag and drop onto the composer still attaches), Connectors (on or off
 * for this conversation), Memory (Learn from this chat, KOBE-395) and Skills (a chip the server
 * checks). No Apps or Browse apps (KOBE-975, Chris 2026-12-12): a card app opens when the agent
 * calls its tool, and the pickers are in the rail's Apps tab (Mod+Shift+X, the palette's Browse
 * apps). Radix's menu button: Enter, Space or the arrows open it, arrows move and open submenus, Escape closes and returns the focus. The button
 * carries the Learn state (KOBE-395): a spinner while a pass runs, the count of candidates from
 * this chat waiting in To review, or a dot for new messages since the last pass once the context
 * is more than 30% full (KOBE-840), which pulses once when the server nudges (KOBE-410: enough
 * new messages or a correction). The composer
 * renders it only for the thread's owner (a shared reader gets the banner instead).
 */
export function PlusMenu({
  draft,
  threadId,
  threadRunning = false,
  onAttach,
}: {
  readonly draft: string;
  /** The thread on screen; null for a conversation not started yet. */
  readonly threadId: string | null;
  /** A run holds the thread: the Learn state is read again when it ends. */
  readonly threadRunning?: boolean;
  readonly onAttach: () => void;
}) {
  const [open, setOpen] = useState(false);
  const learn = useLearn(threadId, threadRunning);
  useLearnBindings(learn, threadId);
  // KOBE-840: the red dot waits for the context gauge's figure to pass 30%.
  const contextPercent = useThreadContextPercent();
  const face = plusIndicator(learn.state, contextPercent);
  const pulse = useLearnNudge(threadId, learn.state, contextPercent);
  return (
    <span className="relative inline-flex shrink-0" data-kaiju-plus-wrap="">
      <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenu.Trigger asChild>
          <IconAction
            command="plus-menu"
            className="size-7 shrink-0 rounded-full"
            side="top"
            description={face.description}
            data-kaiju-learn-state={face.mark ?? undefined}
          >
            <PlusFace face={face} pulse={pulse} />
          </IconAction>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal container={chatPortalContainer()}>
          <DropdownMenu.Content
            data-kaiju-portal
            data-kaiju-plus-menu
            side="top"
            align="start"
            sideOffset={6}
            className={PLUS_CONTENT}
          >
            <DropdownMenu.Item className={PLUS_ITEM} data-command="attach" onSelect={onAttach}>
              <PaperclipIcon aria-hidden className="text-icon size-4 shrink-0" />
              Attach files
            </DropdownMenu.Item>
            <ConnectorsSubmenu threadId={threadId} open={open} />
            <MemorySubmenu learn={learn} threadId={threadId} />
            <SkillsSubmenu draft={draft} threadId={threadId} open={open} />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <LearnNotice learn={learn} />
    </span>
  );
}
