"use client";

import { ATTACHED_FOLDERS_MAX } from "@kaiju/protocol";
import { useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { EMPTY_DRAFT } from "../../lib/chat/new-drafts";
import type { ThreadSummary } from "../../lib/chat/types";
import type { AttachPlace } from "../../lib/folders/attached-api";
import type { AttachedState } from "../../lib/folders/attached-store";
import {
  draftConversationFolders,
  markedFolders,
  type ConversationFolder,
} from "../../lib/folders/conversation-folders";
import { ChatSessionContext } from "../chat/kaiju-runtime";
import { useWorkspaceProjects, type WorkspaceProjects } from "../projects/workspace-projects";

const none = () => () => undefined;
const NO_STATES: ReadonlyMap<string, AttachedState> = new Map();
const NO_FOLDERS: readonly ConversationFolder[] = [];

/** What is attached to each place, kept current while shown; `undefined` while nothing is known. */
export function useAttachedTo(
  attached: WorkspaceProjects["attached"] | undefined,
  place: AttachPlace | null,
): AttachedState | undefined {
  const states = useSyncExternalStore(
    attached?.subscribe ?? none,
    () => attached?.snapshot() ?? NO_STATES,
    () => NO_STATES,
  );
  const kind = place?.kind;
  const id = place?.id;
  useEffect(() => {
    if (attached === undefined || kind === undefined || id === undefined) return;
    return attached.watch({ kind, id });
  }, [attached, kind, id]);
  return place === null ? undefined : states.get(`${place.kind}:${place.id}`);
}

export interface ConversationFolders {
  /** False until the lists that say what is attached are read. */
  readonly ready: boolean;
  readonly folders: readonly ConversationFolder[];
  /**
   * A new conversation whose folder list could not be read: it starts with every folder that
   * attaches to new conversations, and none can be shown. Reads the list again.
   */
  readonly retry?: (() => void) | undefined;
  /** Folders the conversation itself can have. */
  readonly limit: number;
  readonly draft: boolean;
  /** The conversation is being created with these: they can't change until that is done. */
  readonly sending: boolean;
  /** Only the conversation's owner attaches; others see the list. */
  readonly canChange: boolean;
  /** Why the last send of a new conversation was refused because of them. */
  readonly issue: string | null;
  /** Attaches or takes off; the answer is why it was refused, or undefined. */
  set(folderId: string, attach: boolean): Promise<string | undefined>;
}

/**
 * The shared folders of a conversation (`threadId`), or of the new one of a pane (null, `draftKey`)
 * (KOBE-1209, AT2, AT9). null where there is no Workspace around the chat (a test pane).
 */
export function useConversationFolders(
  threadId: string | null,
  summary: Pick<ThreadSummary, "readOnly" | "deletedAt"> | undefined,
  draftKey: string,
): ConversationFolders | null {
  const session = useContext(ChatSessionContext);
  const ctx = useWorkspaceProjects();
  const attached = ctx?.attached;
  const ensure = ctx?.ensure;
  useEffect(() => ensure?.(), [ensure]);

  const getDraft = () => session?.drafts.get(draftKey) ?? EMPTY_DRAFT;
  const draft = useSyncExternalStore(session?.drafts.subscribe ?? none, getDraft, getDraft);
  const draftProjectId = draft.projectId;
  const own = useAttachedTo(attached, threadId === null ? null : { kind: "thread", id: threadId });
  const ofProject = useAttachedTo(
    attached,
    threadId === null && draftProjectId !== null ? { kind: "project", id: draftProjectId } : null,
  );
  // Moved to another project, or changed in another tab.
  useEffect(() => {
    if (threadId === null) return;
    return session?.onThreadListChanged(() => attached?.reload({ kind: "thread", id: threadId }));
  }, [session, attached, threadId]);

  const folders = ctx?.folders;
  const foldersRead = ctx?.foldersStatus === "ready";
  // A refused send: the lists here are old. A folder that is gone can't be taken off by hand.
  const issue = draft.folderIssue;
  /** Read at least once: after a later failure the last list stays, and is what is sent. */
  const known = useRef(false);
  if (foldersRead) known.current = true;
  const reload = ctx?.reload;
  useEffect(() => {
    if (issue !== null) reload?.();
  }, [issue, reload]);
  useEffect(() => {
    if (!foldersRead || folders === undefined) return;
    session?.drafts.keepOnly(new Set([...folders.values()].map((f) => f.id)));
    session?.drafts.sawMarked(markedFolders(folders.values()).map((f) => f.id));
  }, [session, foldersRead, folders]);
  const shown = useMemo(() => {
    if (threadId !== null) return own?.folders ?? NO_FOLDERS;
    if (folders === undefined) return NO_FOLDERS;
    return draftConversationFolders(folders.values(), draft, ofProject?.folders ?? []);
  }, [threadId, own, folders, draft, ofProject]);

  const set = useCallback(
    async (folderId: string, attach: boolean): Promise<string | undefined> => {
      if (session === null || attached === undefined) return undefined;
      if (threadId === null) {
        session.drafts.setFolder(draftKey, folderId, attach);
        return undefined;
      }
      const refused = await attached.change({ kind: "thread", id: threadId }, folderId, attach);
      if (refused === undefined) session.foldersChanged(threadId);
      return refused?.message;
    },
    [session, attached, threadId, draftKey, folders],
  );

  if (session === null || ctx === null) return null;
  return {
    ready: threadId === null ? ctx.foldersStatus === "ready" : own?.status === "ready",
    folders: shown,
    retry:
      threadId === null && ctx.foldersStatus === "error" && !known.current ? reload : undefined,
    limit: own?.limit ?? ATTACHED_FOLDERS_MAX,
    draft: threadId === null,
    sending: threadId === null && draft.sending,
    canChange:
      threadId === null ||
      (summary !== undefined && summary.readOnly !== true && summary.deletedAt == null),
    issue: threadId === null ? issue : null,
    set,
  };
}
