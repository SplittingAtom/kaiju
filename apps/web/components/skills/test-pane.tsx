"use client";

import "../../lib/security/zod-jitless";
import "../../app/chat-global.css";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { useEffect, useMemo, useState } from "react";
import type { ApiError } from "../../lib/api/client";
import { createChatApi, type ChatApi } from "../../lib/chat/api";
import { ChatSession } from "../../lib/chat/session";
import type { EventSourceFactory } from "../../lib/chat/stream";
import { createThreadListAdapter } from "../../lib/chat/thread-list-adapter";
import { ChatSessionContext, IsolatedRuntimeScope, useKaijuRuntime } from "../chat/kaiju-runtime";
import { DomIdScopeContext } from "../chat/pane-context";
import { ThreadView } from "../chat/thread-view";
import { IconActionProvider } from "../shell/icon-action";
import { Button } from "../ui/console";
import { ErrorNotice } from "../admin/error-notice";
import { SaveCaseForm } from "./save-test-case";
import { SaveCaseProvider, type TestExchange } from "./save-test-case-action";
import type { DraftEditor } from "./use-draft-editor";

export interface SkillTestPaneProps {
  readonly teamId: string;
  readonly draftId: string;
  /** Writes the editor's pending edits: every message tests the draft as it is now. */
  readonly flush: () => Promise<unknown>;
  /** The draft's editor: answers then offer "Save as eval case" (KOBE-964). */
  readonly editor?: DraftEditor | undefined;
  /** Tests inject the API transport and the event stream. */
  readonly fetchFn?: typeof fetch | undefined;
  readonly eventSource?: EventSourceFactory | undefined;
  readonly newKey?: (() => string) | undefined;
}

/** The suffix of the test chat's element ids (`kaiju-composer-skill-test`). */
const TEST_CHAT_IDS = "skill-test";

/** One test chat: remounted (`key`) for a fresh one. */
function TestChat({
  teamId,
  api,
  draftId,
  eventSource,
  newKey,
  onError,
}: {
  readonly teamId: string;
  readonly api: ChatApi;
  readonly draftId: string;
  readonly eventSource?: EventSourceFactory | undefined;
  readonly newKey?: (() => string) | undefined;
  readonly onError: (error: ApiError) => void;
}) {
  const session = useMemo(
    () => new ChatSession({ teamId, api, eventSource, newKey, testSkillDraftId: draftId }),
    [teamId, api, draftId, eventSource, newKey],
  );
  useEffect(() => () => session.dispose(), [session]);
  const [threadId, setThreadId] = useState<string | undefined>();
  // The pane shows one chat; its threads are listed in the chat's Workbench group.
  const adapter = useMemo(() => {
    const base = createThreadListAdapter(session, { onError });
    return { ...base, list: async () => ({ threads: [] }) };
  }, [session, onError]);
  const runtime = useKaijuRuntime({ session, adapter, threadId, onThreadIdChange: setThreadId });
  return (
    <ChatSessionContext.Provider value={session}>
      <AssistantRuntimeProvider runtime={runtime}>
        <IconActionProvider>
          {/* Ids of its own beside the conversation's (KOBE-982). */}
          <DomIdScopeContext value={TEST_CHAT_IDS}>
            <ThreadView />
          </DomIdScopeContext>
        </IconActionProvider>
      </AssistantRuntimeProvider>
    </ChatSessionContext.Provider>
  );
}

/**
 * The Workbench test pane (KOBE-323, SK13): a chat with the Kaiju agent that loads only this draft
 * as it is now (pending edits are saved before each message, and the server scans it before the
 * run). It runs in the member's own workspace under the team's policy, egress and budgets, and the
 * Used-skill badge shows when the draft was used. Test chats are ordinary conversations, kept in
 * the chat's Workbench group under the team's retention. With the draft's editor, any answer can
 * be saved as an eval case (KOBE-964).
 */
export function SkillTestPane({
  teamId,
  draftId,
  flush,
  editor,
  fetchFn,
  eventSource,
  newKey,
}: SkillTestPaneProps) {
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<ApiError | null>(null);
  const [saving, setSaving] = useState<TestExchange | null>(null);
  const [saved, setSaved] = useState("");
  // One callback while there is an editor: a new editor object per render changes nothing here.
  const canSave = editor !== undefined;
  const onSave = useMemo(
    () =>
      canSave
        ? (exchange: TestExchange) => {
            setSaved("");
            setSaving(exchange);
          }
        : null,
    [canSave],
  );
  const api = useMemo((): ChatApi => {
    const base = createChatApi(teamId, fetchFn);
    return {
      ...base,
      sendMessage: async (...args) => {
        await flush();
        return base.sendMessage(...args);
      },
    };
  }, [teamId, fetchFn, flush]);

  return (
    <section aria-labelledby="skill-test-heading" className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="skill-test-heading" className="m-0 text-base font-semibold">
          Test
        </h2>
        <Button size="sm" onClick={() => setGeneration((n) => n + 1)}>
          New test chat
        </Button>
      </div>
      <p className="m-0 mb-2 text-sm text-console-muted">
        Only this draft is loaded, as it is now. Test chats are kept in the chat&apos;s Workbench
        group and count toward budgets.
      </p>
      {error && <ErrorNotice error={error} />}
      {editor && saving && (
        <SaveCaseForm
          key={`${saving.prompt}\u0000${saving.answer}`}
          teamId={teamId}
          editor={editor}
          exchange={saving}
          onDone={(added) => {
            setSaving(null);
            if (added) setSaved(added);
          }}
        />
      )}
      {editor && (
        <p role="status" className="m-0 mb-2 text-sm">
          {saved}
        </p>
      )}
      <div
        data-kaiju-chat
        className="box-border flex h-[34rem] max-h-[80vh] flex-col overflow-hidden rounded-lg border border-console-border"
      >
        <SaveCaseProvider onSave={onSave}>
          {/* Beside the chat, inside the conversation's runtime (KOBE-982). */}
          <IsolatedRuntimeScope key={generation}>
            <TestChat
              teamId={teamId}
              api={api}
              draftId={draftId}
              eventSource={eventSource}
              newKey={newKey}
              onError={setError}
            />
          </IsolatedRuntimeScope>
        </SaveCaseProvider>
      </div>
    </section>
  );
}
