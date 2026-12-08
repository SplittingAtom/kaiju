"use client";

import { IconAction } from "../shell/icon-action";
import styles from "./chat.module.css";

export const THREAD_NOT_FOUND_NOTICE =
  "That conversation is not in this Workspace: it was deleted, or it belongs to another Workspace. This is a new conversation.";

/**
 * KOBE-933: the address named a thread the active Workspace does not have (a stale link, a
 * deleted thread, another Workspace's), so a new conversation opened in its place.
 */
export function ThreadNotFoundNotice({
  shown,
  onDismiss,
}: {
  readonly shown: boolean;
  readonly onDismiss: () => void;
}) {
  if (!shown) return null;
  return (
    <div className={styles.noteBanner} role="status">
      <p>{THREAD_NOT_FOUND_NOTICE}</p>
      <IconAction
        command="dismiss-notice"
        label="Dismiss conversation not found notice"
        size="sm"
        className="shrink-0"
        onClick={onDismiss}
      />
    </div>
  );
}
