"use client";

import "../../../../lib/security/zod-jitless";
import "../../../../app/chat-global.css";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { useEffect, useMemo, useState } from "react";
import { createChatApi, type ChatApi } from "../../../../lib/chat/api";
import { ChatSession } from "../../../../lib/chat/session";
import type { EventSourceFactory } from "../../../../lib/chat/stream";
import { createThreadListAdapter } from "../../../../lib/chat/thread-list-adapter";
import type { ApiError } from "../../../../lib/api/client";
import {
  ChatSessionContext,
  IsolatedRuntimeScope,
  useKaijuRuntime,
} from "../../../chat/kaiju-runtime";
import { DomIdScopeContext } from "../../../chat/pane-context";
import { ThreadView } from "../../../chat/thread-view";
import { IconActionProvider } from "../../../shell/icon-action";
import { Button } from "../../../ui/console";
import { ErrorNotice } from "../../error-notice";

export interface AgentTestPaneProps {
  readonly teamId: string;
  readonly agentId: string;
  /** Tests inject the API transport and the event stream. */
  readonly fetchFn?: typeof fetch | undefined;
  readonly eventSource?: EventSourceFactory | undefined;
  readonly newKey?: (() => string) | undefined;
  readonly reopenDelayMs?: ((attempt: number) => number) | undefined;
  /** The test conversation's id once it exists (Save as scenario, KOBE-1039). */
  readonly onThreadChange?: ((threadId: string | undefined) => void) | undefined;
}

/** The suffix of the test chat's element ids (`kaiju-composer-agent-test`). */
const TEST_CHAT_IDS = "agent-test";

/** One conversation with the draft: remounted (`key`) for a fresh one. */
function TestConversation({
  session: options,
  onError,
  onThreadChange,
}: {
  readonly session: {
    readonly teamId: string;
    readonly api: ChatApi;
    readonly agentId: string;
  } & Pick<AgentTestPaneProps, "eventSource" | "newKey" | "reopenDelayMs">;
  readonly onError: (error: ApiError) => void;
  readonly onThreadChange?: ((threadId: string | undefined) => void) | undefined;
}) {
  const { teamId, api, agentId, eventSource, newKey, reopenDelayMs } = options;
  const session = useMemo(
    () =>
      new ChatSession({ teamId, api, eventSource, newKey, reopenDelayMs, testAgentId: agentId }),
    [teamId, api, agentId, eventSource, newKey, reopenDelayMs],
  );
  useEffect(() => () => session.dispose(), [session]);
  const [threadId, setThreadId] = useState<string | undefined>();
  useEffect(() => onThreadChange?.(threadId), [threadId, onThreadChange]);
  // The pane has no thread list: the adapter only creates and reads this one test thread.
  const adapter = useMemo(() => {
    const base = createThreadListAdapter(session, { onError });
    return { ...base, list: async () => ({ threads: [] }) };
  }, [session, onError]);
  const runtime = useKaijuRuntime({ session, adapter, threadId, onThreadIdChange: setThreadId });
  return (
    <ChatSessionContext.Provider value={session}>
      <AssistantRuntimeProvider runtime={runtime}>
        <IconActionProvider>
          {/* Ids of its own beside the conversation's (as the skill test chat, KOBE-982). */}
          <DomIdScopeContext value={TEST_CHAT_IDS}>
            <ThreadView />
          </DomIdScopeContext>
        </IconActionProvider>
      </AssistantRuntimeProvider>
    </ChatSessionContext.Provider>
  );
}

/**
 * The builder's test pane (KOBE-85): the restyled chat (#65) on the agent's saved, unpublished
 * draft. The server runs it through the normal run start (resolver, approval floor, budgets,
 * policy); its threads are flagged as test threads and never show up in the chat's lists.
 */
export function AgentTestPane({
  teamId,
  agentId,
  fetchFn,
  eventSource,
  newKey,
  reopenDelayMs,
  onThreadChange,
}: AgentTestPaneProps) {
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<ApiError | null>(null);
  const api = useMemo(() => createChatApi(teamId, fetchFn), [teamId, fetchFn]);

  async function clear() {
    const res = await api.clearTestThreads(agentId);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    setGeneration((n) => n + 1);
  }

  return (
    <div className="my-6">
      <div className="my-4 flex flex-wrap items-center gap-2">
        <Button onClick={() => setGeneration((n) => n + 1)}>New test chat</Button>
        <Button onClick={() => void clear()}>Clear test chats</Button>
        <span className="text-sm text-console-muted">
          Test chats are private to you, kept out of your conversation list, and still count toward
          budgets.
        </span>
      </div>
      {error && <ErrorNotice error={error} />}
      <div
        data-kaiju-chat
        className="box-border flex h-[34rem] max-h-[80vh] flex-col overflow-hidden rounded-lg border border-console-border"
      >
        {/* Beside the chat, the builder is inside the conversation's runtime: its own runtime
            must not nest in it (assistant-ui refuses, and the page crashed on Test chat). */}
        <IsolatedRuntimeScope
          // A new key is a fresh session and conversation.
          key={generation}
        >
          <TestConversation
            session={{ teamId, api, agentId, eventSource, newKey, reopenDelayMs }}
            onError={setError}
            onThreadChange={onThreadChange}
          />
        </IsolatedRuntimeScope>
      </div>
    </div>
  );
}
