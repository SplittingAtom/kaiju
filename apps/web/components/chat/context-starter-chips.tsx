"use client";

import { ThreadPrimitive } from "@assistant-ui/react";
import type { ContextStarterMember } from "@kaiju/protocol";
import { useEffect, useId, useMemo, useState, useSyncExternalStore, type MouseEvent } from "react";
import {
  artifactsOfDraft,
  ContextStarterLoader,
  type ContextStartersView,
} from "../../lib/chat/context-starters";
import type { ChatSession } from "../../lib/chat/session";
import { useDraftFiles } from "./attachment-chips";
import { useChatSession } from "./kaiju-runtime";
import { useNewDraftKey } from "./pane-context";
import { focusComposerOf, SMART_STARTERS_HINT, STARTER_CHIP } from "./smart-starter-chips";

/** The heading over the chips (spec smart-starters §7.4). */
export const CONTEXT_STARTERS_HEADING = "Suggested for your attachments";
/** The control beside the heading that writes the member's hide. */
export const CONTEXT_STARTERS_HIDE = "Hide suggestions";
/** Said once, politely, when the model's chips replace the first ones. */
export const CONTEXT_STARTERS_UPDATED = "Suggestions updated";
/** Shown in the row while something is attached and no chip has come yet. */
export const CONTEXT_STARTERS_FINDING = "Finding suggestions…";

/** What the live region says: the first chips, then each time the model's chips replace them. */
export function contextStartersAnnouncement(count: number, updates: number): string {
  if (count === 0) return "";
  if (updates > 0) return CONTEXT_STARTERS_UPDATED;
  return count === 1
    ? "1 suggestion for your attachments"
    : `${count} suggestions for your attachments`;
}
export const CONTEXT_STARTERS_HIDE_FAILED = "Could not hide the suggestions. Try again.";

/** What the composer of a new conversation offers for its attachments, and whether it replaces. */
export interface ContextStarters {
  readonly view: ContextStartersView;
  /**
   * Something is attached and its chips are on screen or on their way: the agent's starters and
   * the Smart Starter chips step aside (CS-5).
   */
  readonly replacing: boolean;
  /** Saves the member's hide (true once saved). */
  hide(): Promise<boolean>;
}

/**
 * The member's settings: re-read (from the session's one-minute cache) whenever `ask` changes,
 * and at once after a hide or a `403 disabled`.
 */
function useMemberSettings(
  session: ChatSession,
  enabled: boolean,
  ask: string,
): ContextStarterMember | null {
  const [member, setMember] = useState<ContextStarterMember | null>(null);
  const [changed, setChanged] = useState(0);
  useEffect(() => session.subscribeContextStarters(() => setChanged((n) => n + 1)), [session]);
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    void session.contextStarterMember().then((m) => {
      if (current) setMember(m);
    });
    return () => {
      current = false;
    };
  }, [session, enabled, ask, changed]);
  return member;
}

/**
 * Context-aware starters (KOBE-1002, spec smart-starters §7) for the composer of this pane's new
 * conversation: `enabled` only while it is new and empty (CS-9) and writable. Asks nothing while
 * the Site or the Workspace has them off or the member hid them; each pane has its own draft and
 * its own loader.
 */
export function useContextStarters(enabled: boolean): ContextStarters {
  const session = useChatSession();
  const draft = useNewDraftKey();
  const files = useDraftFiles(draft);
  const mentions = useSyncExternalStore(
    session.mentions.subscribe,
    () => session.mentions.chips(draft),
    () => session.mentions.chips(draft),
  );
  const items = useSyncExternalStore(
    session.appItems.subscribe,
    () => session.appItems.snapshot(draft).items,
    () => session.appItems.snapshot(draft).items,
  );
  const agentId = useSyncExternalStore(
    session.subscribeDraftAgent,
    () => session.draftAgent?.id ?? null,
    () => null,
  );
  const attachedCount = files.length + mentions.length + items.length;
  const member = useMemberSettings(session, enabled && attachedCount > 0, String(attachedCount));
  const on = enabled && member !== null && member.active && !member.hidden;
  const artifacts = useMemo(
    () => (on ? artifactsOfDraft({ files, mentions, items }) : []),
    [on, files, mentions, items],
  );
  const loader = useMemo(
    () =>
      new ContextStarterLoader((body, signal) => session.api.contextStarters(body, signal), {
        onDisabled: () => session.contextStartersOff(),
      }),
    [session],
  );
  useEffect(() => () => loader.dispose(), [loader]);
  useEffect(() => loader.update(agentId, artifacts), [loader, agentId, artifacts]);
  const view = useSyncExternalStore(loader.subscribe, loader.snapshot, loader.snapshot);
  const replacing = artifacts.length > 0 && (view.pending || view.chips.length > 0);
  return { view, replacing, hide: () => session.setContextStarterHidden(true) };
}

/**
 * The chips for the composer's attachments (spec smart-starters §7.4), in place of the agent's
 * starters and the Smart Starter chips: a labelled list under "Suggested for your attachments",
 * at most four. A chip fills the composer, moves the focus there and never sends; the model's
 * chips take the template chips' slots (the text fades in, at once with reduced motion) and are
 * announced once each. "Hide suggestions" saves the member's hide and returns the focus to the
 * composer. While no chip has come yet the row says "Finding suggestions…" (the other starters
 * are hidden meanwhile, so the row does not collapse).
 */
export function ContextStarterChips({ context }: { readonly context: ContextStarters }) {
  const headingId = useId();
  const hintId = useId();
  const [failed, setFailed] = useState(false);
  const { chips, updates } = context.view;
  const announcement = contextStartersAnnouncement(chips.length, updates);

  async function onHide(event: MouseEvent<HTMLButtonElement>) {
    const root = event.currentTarget.closest("[data-kaiju-composer]") ?? document;
    const input = root.querySelector<HTMLTextAreaElement>("textarea");
    setFailed(false);
    if (await context.hide()) input?.focus();
    else setFailed(true);
  }

  return (
    <section
      aria-labelledby={headingId}
      data-kaiju-context-starters
      className="animate-in fade-in fill-mode-both flex flex-col gap-2 duration-200 motion-reduce:animate-none"
    >
      <div className="flex flex-wrap items-baseline gap-x-3 px-1">
        <h2 id={headingId} className="text-muted-foreground m-0 text-xs font-medium">
          {CONTEXT_STARTERS_HEADING}
        </h2>
        <button
          type="button"
          onClick={onHide}
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 rounded-sm bg-transparent px-1 text-xs underline-offset-2 outline-none hover:underline focus-visible:ring-2"
        >
          {CONTEXT_STARTERS_HIDE}
        </button>
      </div>
      <p id={hintId} className="sr-only">
        {SMART_STARTERS_HINT}
      </p>
      {chips.length === 0 ? (
        <p className="text-muted-foreground m-0 px-1 text-sm">{CONTEXT_STARTERS_FINDING}</p>
      ) : (
        <ul role="list" aria-labelledby={headingId} className="flex flex-wrap gap-2">
          {chips.map((chip, slot) => (
            // Keyed by slot: the model's chips take the template chips' places, the row stays put.
            <li key={slot} className="max-w-full">
              <ThreadPrimitive.Suggestion prompt={chip.prompt} asChild>
                <button
                  type="button"
                  className={STARTER_CHIP}
                  title={chip.prompt}
                  aria-describedby={hintId}
                  onClick={focusComposerOf}
                >
                  <span
                    key={chip.label}
                    className="animate-in fade-in duration-300 motion-reduce:animate-none"
                  >
                    {chip.label}
                  </span>
                </button>
              </ThreadPrimitive.Suggestion>
            </li>
          ))}
        </ul>
      )}
      {/* Mounted with the row; a new span per update is new content, so each is announced. */}
      <p role="status" className="sr-only">
        <span key={`${updates}-${chips.length > 0}`}>{announcement}</span>
      </p>
      {failed && (
        <p role="alert" className="text-destructive m-0 px-1 text-xs">
          {CONTEXT_STARTERS_HIDE_FAILED}
        </p>
      )}
    </section>
  );
}
