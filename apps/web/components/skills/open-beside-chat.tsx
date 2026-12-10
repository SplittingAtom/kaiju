"use client";

import type { ComponentProps } from "react";
import { requestOpenSkill } from "../../lib/skills/skill-tabs";
import { usePanelClose } from "../shell/panel-close";
import { Button } from "../ui/console";

/**
 * "Open beside chat" on a Skills page over the chat (KOBE-963, spec §6.3): the draft's builder
 * opens in the artifact column, in the conversation on screen (the focused pane's), and the panel
 * closes (asking first about unsaved edits). Pending edits are written first. Only inside the panel
 * over the workspace, where there is a chat to open it beside.
 */
export function OpenBesideChat({
  draftId,
  flush,
  label = "Open beside chat",
  ...button
}: {
  readonly draftId: string;
  readonly flush?: () => Promise<unknown>;
  readonly label?: string;
} & Omit<ComponentProps<typeof Button>, "onClick" | "children">) {
  const close = usePanelClose();
  if (close === null) return null;
  return (
    <Button
      {...button}
      onClick={async () => {
        await flush?.();
        requestOpenSkill(draftId);
        close();
      }}
    >
      {label}
    </Button>
  );
}

/** Opens a draft beside the chat from a Skills page (the panel closes). */
export function useOpenBesideChat(): ((draftId: string) => void) | null {
  const close = usePanelClose();
  if (close === null) return null;
  return (draftId) => {
    requestOpenSkill(draftId);
    close();
  };
}
