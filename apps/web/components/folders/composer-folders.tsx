"use client";

/**
 * Shared folders beside the composer (KOBE-1209, AT2): the button with how many the conversation
 * has, and its list. The list and the chips of a new conversation load when they are needed.
 */
import { Popover } from "radix-ui";
import { lazy, Suspense, useState } from "react";
import { visible } from "../../lib/security/visible";
import { chatPortalContainer } from "../ui/chat-portal";
import { IconAction } from "../shell/icon-action";
import { useBindCommands } from "../shell/command-bindings";
import type { ConversationFolders } from "./use-conversation-folders";

const ConversationFoldersPanel = lazy(() => import("./conversation-folders-panel"));
const DraftFolderChips = lazy(() => import("./draft-folder-chips"));

const words = (n: number) => (n === 1 ? "1 attached" : `${n} attached`);

export function ComposerFolders({
  conversation,
}: {
  readonly conversation: ConversationFolders | null;
}) {
  const [open, setOpen] = useState(false);
  useBindCommands(
    conversation === null ? {} : { "attached-folders": { onSelect: () => setOpen(true) } },
  );
  if (conversation === null) return null;
  const count = conversation.folders.length;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <IconAction
          command="attached-folders"
          label="Shared folders"
          className="size-7 shrink-0 rounded-full"
          aria-haspopup="dialog"
          {...(count > 0 ? { badge: words(count), count } : {})}
        />
      </Popover.Trigger>
      <Popover.Portal container={chatPortalContainer()}>
        <Popover.Content
          data-kaiju-portal
          aria-label="Shared folders"
          align="start"
          side="top"
          sideOffset={4}
          className="bg-background text-foreground z-50 flex w-72 flex-col gap-1 rounded-lg border p-2 shadow-md"
        >
          <Suspense
            fallback={
              <p role="status" className="text-muted-foreground m-0 px-2 text-xs">
                Loading…
              </p>
            }
          >
            <ConversationFoldersPanel conversation={conversation} />
          </Suspense>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Above the input of a new conversation: what it starts with, to take off. */
export function ComposerFolderChips({
  conversation,
  onRemoved,
}: {
  readonly conversation: ConversationFolders | null;
  readonly onRemoved: () => void;
}) {
  if (conversation === null || !conversation.draft) return null;
  const { folders, issue, retry } = conversation;
  if (folders.length === 0 && issue === null && retry === undefined) return null;
  return (
    <Suspense fallback={null}>
      <DraftFolderChips conversation={conversation} onRemoved={onRemoved} />
    </Suspense>
  );
}

/** For who reads a conversation and can't attach: the names. */
export function AttachedFolderNames({
  conversation,
}: {
  readonly conversation: ConversationFolders | null;
}) {
  if (conversation === null || conversation.folders.length === 0) return null;
  return (
    <p className="text-muted-foreground m-0 px-2 text-xs">
      Shared folders:{" "}
      {conversation.folders
        .map((f) => visible(f.name) + (f.archivedAt === null ? "" : " (archived)"))
        .join(", ")}
    </p>
  );
}
