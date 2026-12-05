"use client";

import { ThreadListItemPrimitive, useAui, useAuiState } from "@assistant-ui/react";
import { useContext, useId } from "react";
import { SHARED_THREAD_DRAG_TYPE, THREAD_DRAG_TYPE } from "../../lib/chat/organize";
import { useHitNote } from "./hit-note";
import { placementOf } from "../../lib/chat/thread-groups";
import { IconAction } from "../shell/icon-action";
import { ThreadFileMap, useThreadFiles } from "../shell/thread-file-row";
import { useCleanupRow } from "../shell/thread-cleanup";
import styles from "./chat.module.css";
import { ThreadActivityDot, useRowActivity, useRowUnread } from "./thread-activity";
import { ThreadRowMenu } from "./thread-row-menu";

/**
 * One thread in the rail (D16): open it; its ⋯ menu copies, regenerates, pins, moves, archives or
 * moves it to Trash (KOBE-292, KOBE-220; rename is the conversation header's pencil), and a trash
 * icon on hover or focus moves it there too (KOBE-466). In Trash:
 * restore or delete forever. No hover card or tooltip (KOBE-847). The
 * member's own rows can be dragged onto a project header to move there (CE19), and any row onto a
 * folder in the Threads panel's tree to file it there (KOBE-536, TF8). In the Threads panel
 * (KOBE-614) the row hugs its title, with the pin, trash and ⋯ right after it, and shows a pill
 * on hover or keyboard focus; its ⋯ menu has "Files (N)…" when the thread used files.
 */
function ThreadItem({ archived }: { readonly archived: boolean }) {
  const aui = useAui();
  const title = useAuiState((s) => s.threadListItem.title) || "Untitled conversation";
  const remoteId = useAuiState((s) => s.threadListItem.remoteId);
  const shared = useAuiState((s) => placementOf(s.threadListItem.custom).shared);
  // Own rows drag onto a project header or a folder; shared ones onto a folder only (TF8).
  const movable = !archived && remoteId !== undefined;
  // A run going or an approval waiting, live, also while another thread is open (KOBE-301).
  const activity = useRowActivity();
  const unread = useRowUnread();
  const described = activity !== "idle" || unread;
  const activityId = useId();
  // In the Threads panel's search (KOBE-453): where this thread matched.
  const hitNote = useHitNote(remoteId);
  const inPanel = useContext(ThreadFileMap) !== null;
  const files = useThreadFiles(remoteId, title);
  // Clean up (KOBE-902): a matching row is bold, with its tick (never the bold alone).
  const cleanup = useCleanupRow(archived ? undefined : remoteId);

  return (
    <li
      data-kaiju-thread={remoteId}
      draggable={movable || undefined}
      onDragStart={
        movable
          ? (e) => {
              e.dataTransfer.setData(THREAD_DRAG_TYPE, remoteId);
              if (shared) e.dataTransfer.setData(SHARED_THREAD_DRAG_TYPE, remoteId);
              e.dataTransfer.effectAllowed = "move";
            }
          : undefined
      }
    >
      <ThreadListItemPrimitive.Root
        className={`group/row ${styles.threadItem}${inPanel ? ` ${styles.panelRow}` : ""}`}
        data-kaiju-activity={activity}
        data-kaiju-cleanup={cleanup ? (cleanup.ticked ? "ticked" : "unticked") : undefined}
      >
        {cleanup && (
          <input
            type="checkbox"
            className="shrink-0"
            checked={cleanup.ticked}
            onChange={cleanup.toggle}
            aria-label={`Move ${title} to Trash`}
          />
        )}
        <ThreadActivityDot activity={activity} id={activityId} unread={unread} />
        <ThreadListItemPrimitive.Trigger
          className={`${styles.threadTrigger}${cleanup ? " font-semibold" : ""}`}
          aria-describedby={described ? activityId : undefined}
        >
          <ThreadListItemPrimitive.Title fallback="Untitled conversation" />
        </ThreadListItemPrimitive.Trigger>
        <span className={styles.itemActions}>
          {files.pin}
          {archived ? (
            <>
              <ThreadListItemPrimitive.Unarchive asChild>
                <IconAction
                  command="restore-thread"
                  label={`Restore ${title}`}
                  size="sm"
                  tooltip={false}
                />
              </ThreadListItemPrimitive.Unarchive>
              <IconAction
                command="delete-thread"
                label={`Delete ${title} forever`}
                size="sm"
                tooltip={false}
                onClick={() => {
                  if (
                    window.confirm(
                      `Delete “${title}” forever? Its messages, files and history can't be recovered.`,
                    )
                  ) {
                    void aui.threadListItem.delete();
                  }
                }}
              />
            </>
          ) : (
            <ThreadRowMenu extra={files.binding ? { "thread-files": files.binding } : undefined} />
          )}
        </span>
      </ThreadListItemPrimitive.Root>
      {hitNote}
      {/* In the Threads panel: the files list, opened from the ⋯ menu (KOBE-612, KOBE-614). */}
      {files.list}
    </li>
  );
}

function ListedThreadItem() {
  return <ThreadItem archived={false} />;
}

function TrashThreadItem() {
  return <ThreadItem archived />;
}

/** For `ThreadListPrimitive.ItemByIndex` (module constants: it re-renders on a new object). */
export const THREAD_ITEM = { ThreadListItem: ListedThreadItem } as const;
export const TRASH_ITEM = { ThreadListItem: TrashThreadItem } as const;
