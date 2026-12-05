"use client";

import { MousePointerClickIcon, XIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { useChatSession } from "./kaiju-runtime";

/**
 * The writable composer on screen takes the elements picked in a rendered HTML page (KOBE-880)
 * and, for Send to agent, the page's errors (`composerInserts` under the same draft).
 */
export function usePagePickTarget(draft: string, writable: boolean): void {
  const picks = useChatSession().pagePicks;
  useEffect(() => (writable ? picks.attach(draft) : undefined), [picks, draft, writable]);
}

/**
 * "Picked: <button> "Buy now" (main > button) in index.html, line 42" chips (KOBE-880, HI12):
 * page text shown as text only; × removes one. The chips still shown go with the next message.
 */
export function PagePickChips({ draft }: { readonly draft: string }) {
  const store = useChatSession().pagePicks;
  const picks = useSyncExternalStore(
    store.subscribe,
    () => store.forDraft(draft),
    () => store.forDraft(draft),
  );
  if (picks.length === 0) return null;
  return (
    <ul aria-label="Picked elements" className="flex list-none flex-wrap gap-1.5 px-2">
      {picks.map((label) => (
        <li key={label} className="max-w-full">
          <span
            data-kaiju-page-pick
            title={label}
            className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs"
          >
            <MousePointerClickIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">{label}</span>
            <button
              type="button"
              aria-label={`Remove ${label}`}
              className="rounded-full p-0"
              onClick={() => store.remove(draft, label)}
            >
              <XIcon aria-hidden className="size-3" />
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}
