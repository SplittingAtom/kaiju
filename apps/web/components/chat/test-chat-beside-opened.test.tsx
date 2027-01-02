// @vitest-environment happy-dom
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createChatApi } from "../../lib/chat/api";
import { ChatSession } from "../../lib/chat/session";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { AgentTestPane } from "../admin/team/agent-builder/test-pane";
import { IconActionProvider } from "../shell/icon-action";
import { SkillTestPane } from "../skills/test-pane";
import type { DraftEditor } from "../skills/use-draft-editor";
import { ConversationProviders, usePaneRuntime } from "./chat-pane";
import { ChatSessionContext } from "./kaiju-runtime";
import { ThreadView } from "./thread-view";

/**
 * KOBE-1214: a conversation opened by its address (a link, a reload) is no longer "opening" once
 * it is on screen. The test chats in the canvas beside it are new conversations inside the same
 * providers: they waited for it forever, their message box disabled.
 */
const ID = "22222222-2222-4222-8222-222222222222";
const ignore = () => {};

/** The first pane on the thread its address names, as the workspace wraps it and the canvas. */
function OpenedByAddress({
  fake,
  thread,
  children,
}: {
  readonly fake: FakeKaiju;
  readonly thread: string;
  readonly children: ReactNode;
}) {
  const session = useMemo(
    () =>
      new ChatSession({
        teamId: fake.teamId,
        api: createChatApi(fake.teamId, fake.fetch),
        fetchFn: fake.fetch,
        eventSource: fake.eventSource,
      }),
    [fake],
  );
  useEffect(() => () => session.dispose(), [session]);
  const [threadId, setThreadId] = useState<string | undefined>(thread);
  const { runtime, opening } = usePaneRuntime({
    pane: "primary",
    session,
    threadId,
    setThreadId,
    onListError: ignore,
  });
  return (
    <ChatSessionContext.Provider value={session}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ConversationProviders threadId={threadId ?? null} opening={opening}>
          <IconActionProvider>
            <ThreadView />
          </IconActionProvider>
          <section aria-label="Builder">{children}</section>
        </ConversationProviders>
      </AssistantRuntimeProvider>
    </ChatSessionContext.Provider>
  );
}

beforeEach(() => sessionStorage.clear());
afterEach(cleanup);

it.each([
  [
    "skill",
    (fake: FakeKaiju) => (
      <SkillTestPane
        teamId={fake.teamId}
        draftId={ID}
        flush={async () => null}
        editor={{} as DraftEditor}
        fetchFn={fake.fetch}
        eventSource={fake.eventSource}
      />
    ),
  ],
  [
    "agent",
    (fake: FakeKaiju) => (
      <AgentTestPane
        teamId={fake.teamId}
        agentId={ID}
        fetchFn={fake.fetch}
        eventSource={fake.eventSource}
      />
    ),
  ],
])("the %s test chat can be written in beside it", async (_, pane) => {
  const fake = new FakeKaiju();
  const thread = fake.addThread("Weekly report");
  const prompt = fake.addEntry(thread, null, { role: "user", content: "hi" });
  fake.addEntry(thread, prompt, {
    role: "assistant",
    content: [{ type: "text", text: "hello" }],
  });
  render(
    <OpenedByAddress fake={fake} thread={thread}>
      {pane(fake)}
    </OpenedByAddress>,
  );
  expect(await screen.findByText("hello")).toBeDefined();
  const builder = screen.getByRole("region", { name: "Builder" });
  await waitFor(() => {
    const box = within(builder).getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    expect(box.disabled).toBe(false);
  });
});
