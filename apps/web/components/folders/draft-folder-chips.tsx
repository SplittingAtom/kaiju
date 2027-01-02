"use client";

import { FoldersIcon, XIcon } from "lucide-react";
import { isProjectOnly, sourceText } from "../../lib/folders/conversation-folders";
import { visible } from "../../lib/security/visible";
import type { ConversationFolders } from "./use-conversation-folders";

const CHIP = "bg-background flex max-w-60 items-center gap-1.5 rounded-lg border px-2 py-1 text-xs";

/**
 * The shared folders a new conversation starts with (KOBE-1209, AT9), above the input: the member
 * can take each off before the first message, except the project's. They stay, locked, while the conversation is being created.
 */
export default function DraftFolderChips({
  conversation,
  onRemoved,
}: {
  readonly conversation: ConversationFolders;
  /** The button that had the focus is gone: it goes back to the input. */
  readonly onRemoved: () => void;
}) {
  return (
    <>
      {conversation.folders.length > 0 && (
        <ul aria-label="Shared folders" className="m-0 flex list-none flex-wrap gap-1.5 px-1">
          {conversation.folders.map((f) => (
            <li
              key={f.id}
              className={CHIP}
              title={[visible(f.name), f.archivedAt !== null && "Archived", sourceText(f)]
                .filter(Boolean)
                .join(" · ")}
            >
              <FoldersIcon aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
              <span className="truncate font-medium">{visible(f.name)}</span>
              {f.archivedAt !== null && (
                <span className="text-muted-foreground shrink-0">archived</span>
              )}
              {isProjectOnly(f) ? (
                <span className="text-muted-foreground shrink-0">project</span>
              ) : (
                <button
                  type="button"
                  aria-label={`Take ${visible(f.name)} off this conversation`}
                  className="enabled:hover:bg-muted rounded p-0.5"
                  disabled={conversation.sending}
                  onClick={() => {
                    void conversation.set(f.id, false);
                    onRemoved();
                  }}
                >
                  <XIcon aria-hidden className="size-3" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {conversation.retry !== undefined && (
        <p role="alert" className="m-0 px-1 text-xs">
          The shared folders could not be read, so they can&apos;t be shown here. The conversation
          starts with every folder that attaches to new conversations.{" "}
          <button type="button" className="underline" onClick={conversation.retry}>
            Try again
          </button>
        </p>
      )}
      {conversation.issue !== null && (
        <p role="alert" className="text-destructive m-0 px-1 text-xs">
          {conversation.issue}
        </p>
      )}
    </>
  );
}
