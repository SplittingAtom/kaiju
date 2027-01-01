/**
 * assistant-ui `RemoteThreadListAdapter` over the Thread API (D16, KOBE-34). Trash is the list's
 * "archived" state: archive = move to Trash (`DELETE`, restorable for 30 days), unarchive =
 * restore; delete = "Delete forever" from Trash (KOBE-18, the owner only). A new thread is created
 * untitled: the server titles it after its first answer (CE18, KOBE-219, `thread.updated`), and
 * until then the rail shows the first line of its first message (kept in the session only).
 */
import type { RemoteThreadListAdapter } from "@assistant-ui/react";
import type { ApiError, ApiResult } from "../api/client";
import type { ChatSession, DraftProjectIssue } from "./session";
import { activityOfSummary } from "./thread-activity";
import { placementCustom } from "./thread-groups";
import type { DraftFolders } from "../folders/draft-folders";
import type { ThreadSummary } from "./types";

/** An API failure surfaced through assistant-ui (which expects rejected promises). */
export class ChatApiError extends Error {
  readonly apiError: ApiError;

  constructor(apiError: ApiError) {
    super(apiError.message);
    this.name = "ChatApiError";
    this.apiError = apiError;
  }
}

type RemoteThreadMetadata = Awaited<ReturnType<RemoteThreadListAdapter["fetch"]>>;

export function metadataOf(thread: ThreadSummary, provisional?: string): RemoteThreadMetadata {
  return {
    status: thread.deletedAt === null ? "regular" : "archived",
    remoteId: thread.threadId,
    title: thread.title ?? provisional ?? undefined,
    lastMessageAt: new Date(thread.lastActivityAt),
    // The rail's groups read this (CE5): project, Scheduled, Shared with me; the rail's dot (KOBE-301).
    custom: {
      ...placementCustom(thread),
      activity: activityOfSummary(thread),
    },
  };
}

/** `GET /v1/threads?folder=none`: the member's own threads in no folder (`Current`). */
const NOT_FILED = "none";

/** A page cursor with the list it pages: `<folder>:<server cursor>`. */
function joinCursor(folder: string, cursor: string | null): string | undefined {
  return cursor === null ? undefined : `${folder}:${cursor}`;
}

function splitCursor(cursor: string): { readonly folder: string; readonly inner: string } {
  const at = cursor.indexOf(":");
  return at < 0
    ? { folder: NOT_FILED, inner: cursor }
    : { folder: cursor.slice(0, at), inner: cursor.slice(at + 1) };
}

type GenerateTitle = RemoteThreadListAdapter["generateTitle"];

export interface ThreadListAdapterOptions {
  /** Every failed list or change is reported here (the list shows it as an alert). */
  readonly onError: (error: ApiError) => void;
  /**
   * A thread asked for by id (the address's) could not be read (KOBE-866), with why: a refusal
   * (403, 404) means it will not open; anything else (status 0 for the network, 5xx) may pass.
   */
  readonly onFetchFailed?: (threadId: string, error: ApiError) => void;
}

/** The read of a thread answered: no such thread in the active Workspace for this member. */
export function isThreadNotFound(error: ApiError): boolean {
  return error.status === 404 && error.code === "thread_not_found";
}

/** The refusal of a send in a project (NC5): the mount limit, else the project is unusable. */
function projectIssueOf(err: unknown): DraftProjectIssue | null {
  const apiError = err instanceof ChatApiError ? err.apiError : undefined;
  if (apiError === undefined) return null;
  if (apiError.code === "too_many_mounts") {
    return { kind: "too_many_mounts", message: apiError.message };
  }
  const gone = apiError.status === 403 || apiError.status === 404 || apiError.status === 409;
  return gone ? { kind: "unusable", message: apiError.message } : null;
}

/** Refusals of a creation because of a shared folder of the draft (KOBE-1209), not its project. */
const FOLDER_REFUSALS: Readonly<Record<string, string | undefined>> = {
  folder_archived:
    "A shared folder you attached is archived. Take it off to start this conversation.",
  not_a_folder:
    "One of the attached folders can't be used. Take it off to start this conversation.",
  not_found:
    "A shared folder you attached was deleted. Send your message again to start without it.",
};

function folderIssueOf(err: unknown, sent: readonly string[]): string | null {
  const apiError = err instanceof ChatApiError ? err.apiError : undefined;
  if (apiError === undefined || sent.length === 0) return null;
  if (apiError.code === "folder_limit") return apiError.message;
  return FOLDER_REFUSALS[apiError.code] ?? null;
}

export function createThreadListAdapter(
  session: ChatSession,
  { onError, onFetchFailed }: ThreadListAdapterOptions,
): RemoteThreadListAdapter {
  const api = session.api;
  const unwrap = async <T>(call: Promise<ApiResult<T>>): Promise<T> => {
    const res = await call;
    if (res.ok) return res.data;
    onError(res.error);
    throw new ChatApiError(res.error);
  };

  const meta = (thread: ThreadSummary) =>
    metadataOf(thread, session.provisionalTitle(thread.threadId));

  /**
   * Takes the marked folders the member removed off the conversation just created, before its first
   * message (KOBE-1209). If one stays, nothing is sent: the conversation goes to Trash again.
   */
  const takeOff = async (threadId: string, folders: DraftFolders): Promise<void> => {
    const answers = await Promise.all(
      folders.removed.map((id) => session.attachedApi.detach({ kind: "thread", id: threadId }, id)),
    );
    // A folder deleted meanwhile is off as well.
    const failed = answers.find((res) => !res.ok && res.error.code !== "not_found");
    if (failed === undefined || failed.ok) return;
    await api.trashThread(threadId).catch(() => undefined);
    session.draftFolders.restore(
      folders,
      "A shared folder could not be taken off, so your message was not sent. Try again.",
    );
    onError(failed.error);
    throw new ChatApiError(failed.error);
  };

  return {
    async list(params) {
      const cursor = params?.after;
      if (cursor !== undefined) {
        // The cursor names the list it pages: `Current`'s unfiled threads or one folder's (TF5).
        const { folder, inner } = splitCursor(cursor);
        const page = await unwrap(api.listThreads(inner, folder));
        return {
          threads: page.threads.map(meta),
          nextCursor: joinCursor(folder, page.nextCursor),
        };
      }
      // CE19: the activity list leaves pinned and archived threads out; their own lists (first
      // page, newest first) frame it, so no thread is listed twice when more pages load. The
      // activity list is the member's own: others' shared threads come from their list (CE20).
      // KOBE-536 (TF6): `Current` holds the unfiled ones; the folder chosen in the Threads panel
      // adds its own lists (its pinned and its readable threads, shared ones included).
      const folderId = session.panelMemory.folderId;
      const [pinned, page, shared, archived, trash, folderPinned, folderPage] = await Promise.all([
        unwrap(api.listPinned(NOT_FILED)),
        unwrap(api.listThreads(undefined, NOT_FILED)),
        unwrap(api.listShared()),
        unwrap(api.listArchived()),
        unwrap(api.listTrash()),
        folderId === null ? null : unwrap(api.listPinned(folderId)),
        folderId === null ? null : unwrap(api.listThreads(undefined, folderId)),
      ]);
      // A shared thread filed in the folder is in both /shared and the folder's list: once.
      const seen = new Set<string>();
      const once = (t: ThreadSummary) => {
        if (seen.has(t.threadId)) return false;
        seen.add(t.threadId);
        return true;
      };
      const paged = folderPage ?? page;
      return {
        threads: [
          ...pinned.threads,
          ...page.threads,
          ...shared.threads,
          ...archived.threads,
          ...trash.threads,
          ...(folderPinned?.threads ?? []),
          ...(folderPage?.threads ?? []),
        ]
          .filter(once)
          .map(meta),
        // Load more pages the list on screen: the folder's when one is chosen.
        nextCursor: joinCursor(folderId ?? NOT_FILED, paged.nextCursor),
      };
    },

    async rename(remoteId, newTitle) {
      const title = newTitle.trim();
      await unwrap(api.renameThread(remoteId, title === "" ? null : title.slice(0, 200)));
    },

    async archive(remoteId) {
      await unwrap(api.trashThread(remoteId));
      session.threadTrashChanged();
    },

    async unarchive(remoteId) {
      await unwrap(api.restoreThread(remoteId));
      session.threadTrashChanged();
    },

    async delete(remoteId) {
      await unwrap(api.purgeThread(remoteId));
      session.threadTrashChanged();
    },

    async initialize() {
      const test = session.testAgentId;
      const skillDraftId = session.testSkillDraftId;
      const model = session.takeNextModel();
      const thinking = session.takeNextThinking();
      const agent = session.takeNextAgent();
      const projectId = session.takeNextProject();
      const provisional = session.takeNextTitle();
      // KOBE-451 review MEDIUM-3: connectors turned off before the first message; never for a
      // test chat (the server refuses them there). Taken: the next new conversation starts on.
      const off =
        test === undefined && skillDraftId === undefined ? session.draftConnectors.take() : [];
      const folders =
        test === undefined && skillDraftId === undefined ? session.draftFolders.take() : undefined;
      const added = folders?.added ?? [];
      const created = await unwrap(
        api.createThread(
          // Untitled on purpose: the server titles it after the first answer (KOBE-219).
          undefined,
          // A pinned agent's model wins (2026-10-04): the draft's choice is not sent.
          agent?.model != null ? null : model,
          test !== undefined
            ? { agentId: test, test: true }
            : agent === null || skillDraftId !== undefined
              ? undefined
              : { agentId: agent.id, test: false },
          skillDraftId === undefined ? projectId : null,
          thinking,
          skillDraftId,
          off,
          added,
        ),
      ).catch((err: unknown) => {
        // A refused creation gives the draft its off connectors back.
        for (const id of off) session.draftConnectors.set(id, false);
        // NC5: the draft keeps its project, and the control says why it was refused.
        const folderIssue = folderIssueOf(err, added);
        if (folders) session.draftFolders.restore(folders, folderIssue);
        if (projectId !== null) {
          const issue = folderIssue === null ? projectIssueOf(err) : null;
          session.refuseDraftProject(projectId, issue);
        }
        throw err;
      });
      if (folders !== undefined && folders.removed.length > 0) {
        await takeOff(created.threadId, folders).catch((err: unknown) => {
          for (const id of off) session.draftConnectors.set(id, false);
          if (projectId !== null) session.refuseDraftProject(projectId, null);
          throw err;
        });
      }
      session.setProvisionalTitle(created.threadId, provisional);
      session.seed(created);
      return { remoteId: created.threadId, externalId: undefined };
    },

    generateTitle: (async () =>
      new ReadableStream({
        start(controller) {
          controller.close();
        },
      })) as unknown as GenerateTitle,

    async fetch(threadId) {
      let res: ApiResult<ThreadSummary>;
      try {
        res = await api.threadSummary(threadId);
      } catch (err) {
        const error: ApiError = { status: 0, code: "network_error", message: String(err) };
        onError(error);
        onFetchFailed?.(threadId, error);
        throw new ChatApiError(error);
      }
      if (res.ok) return meta(res.data);
      // A thread not found in this Workspace (a stale link, deleted, another Workspace's) is the
      // workspace's notice, a new conversation (KOBE-933), not the list's error.
      if (!isThreadNotFound(res.error)) onError(res.error);
      onFetchFailed?.(threadId, res.error);
      throw new ChatApiError(res.error);
    },
  };
}
