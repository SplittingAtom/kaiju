"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useState } from "react";
import type { PanelNode } from "../../lib/chat/folder-tree";
import {
  confirmText,
  DEFAULT_PRESET,
  IDLE_PRESETS,
  matchCount,
  outcomeText,
  parseDays,
  periodLabel,
  placeOfNode,
  type IdleThread,
} from "../../lib/chat/thread-cleanup";
import { useChatSession } from "../chat/kaiju-runtime";
import { Button } from "../ui/button";
import chat from "../chat/chat.module.css";

/**
 * Clean up dormant threads (KOBE-902): **Clean up** in the Threads panel's header opens a bar
 * ("Threads idle for" 30 days, 90 days, 6 months, 1 year or a number of days). The member's own
 * matching threads in the chosen place (Current, Archived or a folder; never Trash) show in bold
 * with a ticked checkbox each and a count; pinned threads only with the toggle, threads with a run
 * going never. **Show only these** lists just the matches (the ticks stay); **Move N to Trash**
 * asks once and moves the ticked ones as Delete does.
 */

/** What a thread row needs: whether it matches, whether it is ticked, and the tick. */
export interface CleanupRowsApi {
  isMatch(threadId: string): boolean;
  isTicked(threadId: string): boolean;
  toggle(threadId: string): void;
}

/** Provided around the panel's list while Clean up is open; null elsewhere (the rail, search). */
export const CleanupRows = createContext<CleanupRowsApi | null>(null);

export function useCleanupRow(threadId: string | undefined) {
  const rows = useContext(CleanupRows);
  if (rows === null || threadId === undefined || !rows.isMatch(threadId)) return null;
  return { ticked: rows.isTicked(threadId), toggle: () => rows.toggle(threadId) };
}

type Read =
  | { readonly status: "idle" | "loading" }
  | { readonly status: "ready"; readonly matches: readonly IdleThread[]; readonly more: boolean }
  | { readonly status: "error"; readonly message: string };

const CUSTOM = "custom";

/** The bar's state for the panel's chosen node. */
export function useThreadCleanup(node: PanelNode, announce: (text: string) => void) {
  const session = useChatSession();
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState(DEFAULT_PRESET);
  const [custom, setCustom] = useState("");
  const [includePinned, setIncludePinned] = useState(false);
  const [read, setRead] = useState<Read>({ status: "idle" });
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [showOnly, setShowOnly] = useState(false);
  const [moving, setMoving] = useState(false);
  const [version, setVersion] = useState(0);

  const days =
    preset === CUSTOM
      ? parseDays(custom)
      : (IDLE_PRESETS.find((p) => p.key === preset)?.days ?? null);
  const place = placeOfNode(node);
  const pinned = includePinned && place !== "archived";

  useEffect(() => {
    if (!open || days === null || place === null) {
      setRead({ status: "idle" });
      return;
    }
    let current = true;
    setRead({ status: "loading" });
    setUnticked(new Set());
    void session.cleanup.listIdleThreads({ days, place, includePinned: pinned }).then((res) => {
      if (!current) return;
      setRead(
        res.ok
          ? { status: "ready", matches: res.data.threads, more: res.data.more }
          : { status: "error", message: res.error.message },
      );
    });
    return () => {
      current = false;
    };
  }, [open, days, place, pinned, session, version]);

  const matches = read.status === "ready" ? read.matches : [];
  const matched = useMemo(() => new Set(matches.map((m) => m.threadId)), [matches]);
  const ticked = matches.filter((m) => !unticked.has(m.threadId)).map((m) => m.threadId);

  const toggle = useCallback((threadId: string) => {
    setUnticked((prev) => {
      const next = new Set(prev);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  }, []);

  const rows = useMemo<CleanupRowsApi | null>(
    () =>
      open && matched.size > 0
        ? {
            isMatch: (id) => matched.has(id),
            isTicked: (id) => matched.has(id) && !unticked.has(id),
            toggle,
          }
        : null,
    [open, matched, unticked, toggle],
  );

  const moveTicked = async () => {
    if (ticked.length === 0 || moving) return;
    if (!window.confirm(confirmText(ticked.length))) return;
    setMoving(true);
    try {
      const res = await session.trashMany(ticked);
      announce(outcomeText(res.outcome, res.error));
    } finally {
      setMoving(false);
      setVersion((v) => v + 1);
    }
  };

  const close = () => {
    setOpen(false);
    setShowOnly(false);
  };

  return {
    open,
    toggleOpen: () => (open ? close() : setOpen(true)),
    close,
    preset,
    setPreset,
    custom,
    setCustom,
    includePinned,
    setIncludePinned,
    days,
    place,
    read,
    matches,
    ticked,
    rows,
    toggle,
    showOnly: showOnly && open && read.status === "ready",
    setShowOnly,
    moving,
    moveTicked,
  };
}

export type ThreadCleanup = ReturnType<typeof useThreadCleanup>;

/** The header's **Clean up** button. */
export function CleanupButton({
  cleanup,
  barId,
}: {
  readonly cleanup: ThreadCleanup;
  readonly barId: string;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-expanded={cleanup.open}
      aria-controls={cleanup.open ? barId : undefined}
      onClick={cleanup.toggleOpen}
      data-kaiju-cleanup-toggle=""
    >
      Clean up
    </Button>
  );
}

function statusText(c: ThreadCleanup): string {
  if (c.place === null) {
    return "Threads in Trash are not cleaned up here. Choose Current, Archived or a folder.";
  }
  if (c.days === null) return "Type a number of days from 1 to 3650.";
  if (c.read.status === "loading") return "Looking for idle threads…";
  if (c.read.status === "error") return `Idle threads could not be read: ${c.read.message}`;
  if (c.read.status !== "ready") return "";
  if (c.matches.length === 0)
    return `No threads of yours here are idle for ${periodLabel(c.days)}.`;
  const count = matchCount(c.matches.length, c.days, c.read.more);
  return c.ticked.length === c.matches.length ? count : `${count}, ${c.ticked.length} ticked`;
}

/** The bar under the header: the period, the pinned toggle, the count and the actions. */
export function CleanupBar({
  cleanup: c,
  id,
}: {
  readonly cleanup: ThreadCleanup;
  readonly id: string;
}) {
  const customId = useId();
  const n = c.ticked.length;
  return (
    <section
      id={id}
      aria-label="Clean up threads"
      className="flex flex-col gap-2 rounded-md border p-2 text-sm"
      data-kaiju-cleanup-bar=""
    >
      <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <legend className="mb-1 font-medium">Threads idle for</legend>
        {IDLE_PRESETS.map((p) => (
          <label key={p.key} className="inline-flex items-center gap-1">
            <input
              type="radio"
              name={`${id}-period`}
              value={p.key}
              checked={c.preset === p.key}
              onChange={() => c.setPreset(p.key)}
            />
            {p.label}
          </label>
        ))}
        <label className="inline-flex items-center gap-1">
          <input
            type="radio"
            name={`${id}-period`}
            value={CUSTOM}
            checked={c.preset === CUSTOM}
            onChange={() => c.setPreset(CUSTOM)}
          />
          Custom
        </label>
        {c.preset === CUSTOM && (
          <span className="inline-flex items-center gap-1">
            <input
              id={customId}
              type="number"
              inputMode="numeric"
              min={1}
              max={3650}
              value={c.custom}
              onChange={(e) => c.setCustom(e.target.value)}
              className="h-7 w-20 rounded-md border bg-background px-2"
              aria-invalid={c.custom !== "" && c.days === null ? true : undefined}
            />
            <label htmlFor={customId}>days</label>
          </span>
        )}
      </fieldset>
      {c.place !== "archived" && (
        <label className="inline-flex items-center gap-1 self-start">
          <input
            type="checkbox"
            checked={c.includePinned}
            onChange={(e) => c.setIncludePinned(e.target.checked)}
          />
          Include pinned threads
        </label>
      )}
      <p role="status" aria-live="polite" data-kaiju-cleanup-count="">
        {statusText(c)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-pressed={c.showOnly}
          disabled={c.read.status !== "ready" || c.matches.length === 0}
          onClick={() => c.setShowOnly(!c.showOnly)}
        >
          Show only these
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={n === 0 || c.moving}
          onClick={() => void c.moveTicked()}
        >
          {c.moving ? "Moving…" : `Move ${n} to Trash`}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={c.close}>
          Done
        </Button>
      </div>
    </section>
  );
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

/** **Show only these**: the matches alone, each with its tick and when it was last active. */
export function CleanupList({ cleanup: c }: { readonly cleanup: ThreadCleanup }) {
  return (
    <ul className={chat.threadList} aria-label="Idle threads" data-kaiju-cleanup-list="">
      {c.matches.map((m) => {
        const title = m.title || "Untitled conversation";
        const ticked = c.rows?.isTicked(m.threadId) ?? false;
        return (
          <li key={m.threadId} className="flex items-baseline gap-2 py-1">
            <label className="inline-flex min-w-0 items-baseline gap-2 font-semibold">
              <input
                type="checkbox"
                checked={ticked}
                onChange={() => c.toggle(m.threadId)}
                aria-label={`Move ${title} to Trash`}
              />
              <span className="truncate">{title}</span>
            </label>
            <span className={chat.hint}>
              last active {dateFormat.format(new Date(m.lastActivityAt))}
              {m.pinned ? ", pinned" : ""}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
