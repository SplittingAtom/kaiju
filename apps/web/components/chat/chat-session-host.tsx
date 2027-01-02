"use client";

/**
 * The chat of one team with its session (KOBE-1204): out of `chat-app.tsx`, so that the frame every
 * workspace page preloads does not carry the session's APIs and stores. They come with the chat's
 * own chunk, which ChatApp starts to load on mount.
 */
import { lazy, Suspense, useEffect, useMemo, type ComponentProps } from "react";
import { createChatApi } from "../../lib/chat/api";
import { announceWorkspaceFeed } from "../../lib/files/page-events";
import { ChatSession } from "../../lib/chat/session";
import { ChatSessionContext } from "./chat-session-context";
import { ChatWorkspace } from "./chat-workspace";
import type { ChatAppProps } from "./chat-app";

// The ghost chip of a pointer drag out of an app frame (KOBE-553) reads the session's items.
const FrameDragGhost = lazy(() =>
  import("../apps/frame-drag-ghost").then((m) => ({ default: m.FrameDragGhost })),
);

type SessionProps = Pick<
  ChatAppProps,
  "fetchFn" | "eventSource" | "newKey" | "reopenDelayMs" | "uploadTransport"
>;

export function ChatSessionHost({
  teamId,
  fetchFn,
  eventSource,
  newKey,
  reopenDelayMs,
  uploadTransport,
  threadListSync,
  ...workspace
}: SessionProps &
  Omit<ComponentProps<typeof ChatWorkspace>, "session" | "fetchFn"> & {
    readonly teamId: string;
    readonly threadListSync: NonNullable<ChatAppProps["threadListSync"]>;
  }) {
  const session = useMemo(
    () =>
      new ChatSession({
        teamId,
        api: createChatApi(teamId, fetchFn),
        eventSource,
        newKey,
        reopenDelayMs,
        uploadTransport,
        fetchFn,
        listSync: threadListSync(teamId),
      }),
    [teamId, fetchFn, eventSource, newKey, reopenDelayMs, uploadTransport, threadListSync],
  );
  useEffect(() => () => session.dispose(), [session]);
  useEffect(() => announceWorkspaceFeed(teamId, session.workspaceEvents), [teamId, session]);
  return (
    <ChatSessionContext.Provider value={session}>
      <Suspense fallback={null}>
        <FrameDragGhost />
      </Suspense>
      <ChatWorkspace key={session.teamId} session={session} fetchFn={fetchFn} {...workspace} />
    </ChatSessionContext.Provider>
  );
}
