// @vitest-environment happy-dom
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatApi } from "../../../../lib/chat/api";
import { ChatSession } from "../../../../lib/chat/session";
import { FakeKaiju } from "../../../../lib/chat/testing/fake-kaiju";
import { createThreadListAdapter } from "../../../../lib/chat/thread-list-adapter";
import { must } from "../../../../lib/testing/must";
import { ChatSessionContext, useKaijuRuntime } from "../../../chat/kaiju-runtime";
import { ThreadView } from "../../../chat/thread-view";
import { IconActionProvider } from "../../../shell/icon-action";
import { AgentTestPane } from "./test-pane";

/**
 * The agent builder's Test chat beside the conversation (KOBE-1037 browser spec): the builder sits
 * in the artifact column, inside the conversation's assistant-ui runtime. The test chat's own
 * runtime must not be nested in it (assistant-ui refused, and the whole page crashed on Test
 * chat), and its element ids must not repeat the conversation's.
 */
const AGENT = "11111111-1111-4111-8111-111111111111";

/** The conversation's runtime around `children`, as the chat page wraps the artifact column. */
function OuterChat({ fake, children }: { readonly fake: FakeKaiju; readonly children: ReactNode }) {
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
  const [threadId, setThreadId] = useState<string | undefined>();
  const adapter = useMemo(() => createThreadListAdapter(session, { onError: () => {} }), [session]);
  const runtime = useKaijuRuntime({ session, adapter, threadId, onThreadIdChange: setThreadId });
  return (
    <ChatSessionContext.Provider value={session}>
      <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
    </ChatSessionContext.Provider>
  );
}

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("agent builder Test chat beside the conversation", () => {
  it("renders inside the conversation's runtime and sends to the agent's draft", async () => {
    const fake = new FakeKaiju();
    let n = 0;
    render(
      <OuterChat fake={fake}>
        <section aria-label="Builder">
          <AgentTestPane
            teamId={fake.teamId}
            agentId={AGENT}
            fetchFn={fake.fetch}
            eventSource={fake.eventSource}
            newKey={() => `key-${++n}`}
            reopenDelayMs={() => 0}
          />
        </section>
      </OuterChat>,
    );
    const pane = await screen.findByRole("region", { name: "Builder" });
    const input = await waitFor(() => {
      const box = within(pane).getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
      expect(box.disabled).toBe(false);
      return box;
    });
    await userEvent.setup().type(input, "Hello draft{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    const create = must(fake.requests.find((r) => r.method === "POST" && r.path === "/v1/threads"));
    expect(create.body).toMatchObject({ agent_id: AGENT, test: true });
  });

  it("reports the test conversation's server id once it exists (Save as scenario)", async () => {
    const fake = new FakeKaiju();
    const seen: (string | undefined)[] = [];
    render(
      <OuterChat fake={fake}>
        <section aria-label="Builder">
          <AgentTestPane
            teamId={fake.teamId}
            agentId={AGENT}
            fetchFn={fake.fetch}
            eventSource={fake.eventSource}
            reopenDelayMs={() => 0}
            onThreadChange={(id) => seen.push(id)}
          />
        </section>
      </OuterChat>,
    );
    const pane = await screen.findByRole("region", { name: "Builder" });
    const input = await waitFor(() => {
      const box = within(pane).getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
      expect(box.disabled).toBe(false);
      return box;
    });
    await userEvent.setup().type(input, "Hello draft{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    const serverId = must([...fake.threads.keys()][0]);
    await waitFor(() => expect(seen.at(-1)).toBe(serverId));
  });

  it("has ids of its own beside the conversation", async () => {
    const fake = new FakeKaiju();
    render(
      <OuterChat fake={fake}>
        <IconActionProvider>
          <ThreadView />
        </IconActionProvider>
        <AgentTestPane
          teamId={fake.teamId}
          agentId={AGENT}
          fetchFn={fake.fetch}
          eventSource={fake.eventSource}
        />
      </OuterChat>,
    );
    await waitFor(() =>
      expect(screen.getAllByRole("textbox", { name: "Message" })).toHaveLength(2),
    );
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(ids.filter((id) => id === "kaiju-composer")).toHaveLength(1);
  });
});
