"use client";

import type { ReactNode } from "react";
import { threadExportUrl } from "../../lib/chat/api";
import { deletionDate } from "../../lib/workspace-deletion";
import { InlineLink } from "../shell/text-links";
import { ComposerFooterRow } from "./composer-parts";
import { useChatSession } from "./kaiju-runtime";
import styles from "./chat.module.css";
import { usePendingDeletion, type PendingDeletion } from "./pending-deletion-context";

export {
  PendingDeletionContext,
  usePendingDeletion,
  type PendingDeletion,
} from "./pending-deletion-context";

function when(pending: PendingDeletion): ReactNode {
  return pending.deleteAfter ? (
    <>
      on <time dateTime={pending.deleteAfter}>{deletionDate(pending.deleteAfter)}</time>
    </>
  ) : (
    "soon"
  );
}

/**
 * The banner every member sees in a Workspace pending deletion, with **Export my data** (the
 * member's own conversations, as a download). It cannot be closed: it stays until the Workspace is
 * deleted or a Site admin cancels the deletion.
 */
export function WorkspaceDeletionBanner() {
  const pending = usePendingDeletion();
  const session = useChatSession();
  if (!pending) return null;
  return (
    <div className={styles.dismissibleBanner} role="status" data-kaiju-deletion-banner>
      <p>
        This workspace will be deleted {when(pending)}. It is read-only: you can still read
        conversations, files, projects and memories, but nothing new can be started or changed.
        Download your export before then.{" "}
        <InlineLink href={threadExportUrl(session.teamId)} download>
          Export my data
        </InlineLink>
      </p>
    </div>
  );
}

/** In place of the composer: nothing can be sent in a Workspace pending deletion. */
export function DeletionReadOnlyBanner({
  pending,
  footer,
}: {
  readonly pending: PendingDeletion;
  readonly footer?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className={styles.banner} role="note">
        This workspace is read-only until it is deleted {when(pending)}. You can&apos;t send
        messages or start runs here.
      </p>
      <ComposerFooterRow hint={null} footer={footer} />
    </div>
  );
}
