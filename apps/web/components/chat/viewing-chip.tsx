"use client";

import { EyeIcon, XIcon } from "lucide-react";
import { useCallback, useSyncExternalStore } from "react";
import { useAuiState } from "@assistant-ui/react";
import { fileName } from "../../lib/files/preview";
import { useChatSession } from "./kaiju-runtime";
import { useNewDraftKey } from "./pane-context";

/**
 * "Viewing <file>" on the composer (KOBE-463, FE7): the workspace file open in the artifact
 * column, sent with each message as `viewing` so the agent knows what the member is looking at.
 * × stops sending it until another file is viewed. With two conversations on screen (KOBE-947)
 * only the composer of a pane whose conversation holds the tab shows it.
 */
export function ViewingChip() {
  const viewing = useChatSession().viewing;
  const newDraft = useNewDraftKey();
  const owner = useAuiState((s) => s.threadListItem.remoteId) ?? newDraft;
  const current = useCallback(() => viewing.current(owner), [viewing, owner]);
  const path = useSyncExternalStore(viewing.subscribe, current, () => undefined);
  if (path === undefined) return null;
  const name = fileName(path);
  return (
    <div className="px-2">
      <span
        data-kaiju-viewing-chip={path}
        title={path}
        className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs"
      >
        <EyeIcon aria-hidden className="size-3 shrink-0" />
        <span className="truncate">Viewing {name}</span>
        <button
          type="button"
          aria-label={`Don't send ${name} with the message`}
          className="rounded-full p-0"
          onClick={() => viewing.dismiss(owner)}
        >
          <XIcon aria-hidden className="size-3" />
        </button>
      </span>
    </div>
  );
}
