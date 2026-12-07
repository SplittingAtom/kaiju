"use client";

import { Dialog } from "radix-ui";
import { Button } from "../ui/button";
import { chatPortalContainer } from "../ui/chat-portal";

/**
 * Kaiju's question before an MCP App opens a link outside its connector's allowlist (KOBE-656,
 * Chris 2026-12-06): "This app wants to open <host>. Open?". Only the host is named, in Kaiju's
 * own words; the tab opens only when the member chooses Open. Cancel, Escape or a click outside
 * declines, and the app is told so.
 */
export function OpenLinkDialog({
  ask,
  onAnswer,
}: {
  /** The pending question, or null when none is open. */
  readonly ask: { readonly appTitle: string; readonly host: string } | null;
  readonly onAnswer: (open: boolean) => void;
}) {
  return (
    <Dialog.Root
      open={ask !== null}
      onOpenChange={(open) => {
        if (!open) onAnswer(false);
      }}
    >
      <Dialog.Portal container={chatPortalContainer()}>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/30" data-kaiju-portal />
        <Dialog.Content
          className="bg-background text-foreground fixed top-1/2 left-1/2 z-50 grid w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 gap-3 rounded-lg border p-5 shadow-lg"
          data-kaiju-open-link-dialog
          data-kaiju-portal
        >
          <Dialog.Title className="m-0 text-base font-semibold">Open a link?</Dialog.Title>
          <Dialog.Description className="text-muted-foreground m-0 text-sm break-words">
            This app ({ask?.appTitle}) wants to open <strong>{ask?.host}</strong> in a new tab.
            Open?
          </Dialog.Description>
          <div className="flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button type="button" variant="outline">
                Cancel
              </Button>
            </Dialog.Close>
            <Button type="button" onClick={() => onAnswer(true)}>
              Open
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
