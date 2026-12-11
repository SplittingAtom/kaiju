// @vitest-environment happy-dom
import { AssistantRuntimeProvider, type AssistantRuntime } from "@assistant-ui/react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatApi } from "../../../lib/chat/api";
import { ChatSession } from "../../../lib/chat/session";
import { FakeKaiju } from "../../../lib/chat/testing/fake-kaiju";
import { createThreadListAdapter } from "../../../lib/chat/thread-list-adapter";
import { must } from "../../../lib/testing/must";
import { ChatSessionContext, useKaijuRuntime } from "../../chat/kaiju-runtime";
import { streaming } from "../../chat/testing";
import { ThreadView } from "../../chat/thread-view";
import { IconActionProvider } from "../../shell/icon-action";
import {
  composerFocusStateForTests,
  resetComposerFocusForTests,
  useComposerAutoFocus,
} from "../../chat/use-composer-focus";
import { forbidNativeConfirm, ME, stubApi, TEAM } from "../../admin/testing";
import { SkillTestPane } from "../test-pane";
import type { DraftEditor } from "../use-draft-editor";
import type * as BuilderTestModule from "./builder-test";
import { SkillBuilderTab } from "./skill-builder-tab";

/** A section that fails, to check it stays in its own tab. */
const testTab = vi.hoisted(() => ({ fail: false }));
vi.mock("./builder-test", async (load) => {
  const real = await load<typeof BuilderTestModule>();
  return {
    BuilderTest: (props: Parameters<typeof real.BuilderTest>[0]) => {
      if (testTab.fail) throw new Error("boom");
      return real.BuilderTest(props);
    },
  };
});

/**
 * KOBE-982: the builder's Test tab beside the chat. The artifact column sits inside the
 * conversation's assistant-ui runtime; the test chat's own runtime must not be nested in it
 * (assistant-ui refused, and the builder crashed), and must still send, answer and offer "Save
 * as eval case".
 */
const DRAFT = "22222222-2222-4222-8222-222222222222";

/** The conversation's runtime around `children`, as the chat page wraps the artifact column. */
function OuterChat({
  fake,
  onRuntime,
  children,
}: {
  readonly fake: FakeKaiju;
  /** The conversation's runtime, to send in it and read its thread. */
  readonly onRuntime?: (runtime: AssistantRuntime) => void;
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
  const [threadId, setThreadId] = useState<string | undefined>();
  const adapter = useMemo(() => createThreadListAdapter(session, { onError: () => {} }), [session]);
  const runtime = useKaijuRuntime({ session, adapter, threadId, onThreadIdChange: setThreadId });
  onRuntime?.(runtime);
  return (
    <ChatSessionContext.Provider value={session}>
      <AssistantRuntimeProvider runtime={runtime}>{children}</AssistantRuntimeProvider>
    </ChatSessionContext.Provider>
  );
}

class QuietEventSource {
  readyState = 1;
  onopen = null;
  onerror = null;
  addEventListener() {}
  close() {}
}

beforeEach(() => {
  sessionStorage.clear();
  resetComposerFocusForTests();
  testTab.fail = false;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Skill builder Test tab beside the chat (KOBE-982)", () => {
  it("sends a test message, shows the answer and offers Save as eval case", async () => {
    const fake = new FakeKaiju();
    let n = 0;
    let outer: AssistantRuntime | undefined;
    render(
      <OuterChat fake={fake} onRuntime={(r) => (outer = r)}>
        <SkillTestPane
          teamId={fake.teamId}
          draftId={DRAFT}
          flush={async () => null}
          editor={{} as DraftEditor}
          fetchFn={fake.fetch}
          eventSource={fake.eventSource}
          newKey={() => `test-${++n}`}
        />
      </OuterChat>,
    );
    const user = userEvent.setup();
    const pane = await screen.findByRole("region", { name: "Test" });
    const input = await waitFor(() => {
      const box = within(pane).getByLabelText("Message") as HTMLTextAreaElement;
      expect(box.disabled).toBe(false);
      return box;
    });
    await user.type(input, "Write the Q3 report{Enter}");
    await waitFor(() => expect(fake.threads.size).toBe(1));
    const create = must(fake.requests.find((r) => r.method === "POST" && r.path === "/v1/threads"));
    expect(create.body).toMatchObject({ skill_draft_id: DRAFT });
    const threadId = must([...fake.threads.keys()][0]);
    const run = fake.latestRun(threadId);
    await streaming(fake, run.run_id);
    fake.agent.commitPrompt(run.run_id);
    fake.agent.commit(run.run_id, {
      role: "assistant",
      content: [{ type: "text", text: "Here is the Q3 report." }],
    });
    fake.agent.complete(run.run_id);
    expect(await screen.findByText("Here is the Q3 report.")).toBeDefined();
    expect(await screen.findByRole("button", { name: "Save as eval case" })).toBeDefined();
    // The test chat focused nothing on its own: the conversation's composer keeps that.
    expect(composerFocusStateForTests().loadHandled).toBe(false);

    // The conversation around it is untouched and still sends: its own thread, no draft.
    const conversation = must(outer);
    expect(conversation.thread.getState().messages).toEqual([]);
    await act(async () => {
      conversation.thread.append({
        role: "user",
        content: [{ type: "text", text: "Back to the conversation" }],
      });
    });
    await waitFor(() => expect(fake.threads.size).toBe(2));
    const creates = fake.requests.filter((r) => r.method === "POST" && r.path === "/v1/threads");
    expect(creates).toHaveLength(2);
    expect(creates[1]?.body).not.toHaveProperty("skill_draft_id");
    const outerId = must([...fake.threads.keys()].find((id) => id !== threadId));
    const outerRun = fake.latestRun(outerId);
    expect(outerRun.input).toBe("Back to the conversation");
    await waitFor(() => expect(conversation.threads.mainItem.getState().remoteId).toBe(outerId));
    // The test chat still shows its own exchange only.
    expect(within(pane).queryByText("Back to the conversation")).toBeNull();
    expect(within(pane).getByText("Here is the Q3 report.")).toBeDefined();
  });

  it("has ids of its own: no id twice beside the conversation, its box named just Message", async () => {
    const fake = new FakeKaiju();
    render(
      <OuterChat fake={fake}>
        <IconActionProvider>
          <ThreadView />
        </IconActionProvider>
        <SkillTestPane
          teamId={fake.teamId}
          draftId={DRAFT}
          flush={async () => null}
          editor={{} as DraftEditor}
          fetchFn={fake.fetch}
          eventSource={fake.eventSource}
        />
      </OuterChat>,
    );
    const pane = await screen.findByRole("region", { name: "Test" });
    const box = await within(pane).findByRole("textbox", { name: "Message" });
    expect(screen.getAllByRole("textbox", { name: "Message" })).toHaveLength(2);
    expect(box.id).not.toBe("kaiju-composer");
    // The conversation's own message box keeps its id (focus helpers look it up by it).
    expect(
      document.getElementById("kaiju-composer")?.closest('[aria-labelledby="skill-test-heading"]'),
    ).toBeNull();
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    const twice = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect(twice).toEqual([]);
  });

  it("leaves the page's pending composer focus to the conversation's composer", async () => {
    const fake = new FakeKaiju();
    // A conversation composer asked for the focus and unmounted before its message box came.
    function Slow() {
      const ref = useRef<HTMLTextAreaElement>(null);
      useComposerAutoFocus(ref, "slow");
      return null;
    }
    const slow = render(<Slow />);
    await new Promise((resolve) => setTimeout(resolve, 60));
    slow.unmount();
    expect(composerFocusStateForTests()).toEqual({ loadHandled: true, pending: true });
    render(
      <OuterChat fake={fake}>
        <SkillTestPane
          teamId={fake.teamId}
          draftId={DRAFT}
          flush={async () => null}
          fetchFn={fake.fetch}
          eventSource={fake.eventSource}
        />
      </OuterChat>,
    );
    const pane = await screen.findByRole("region", { name: "Test" });
    const box = await within(pane).findByLabelText("Message");
    await new Promise((resolve) => setTimeout(resolve, 120));
    // The test chat neither took the request nor the focus.
    expect(composerFocusStateForTests().pending).toBe(true);
    expect(document.activeElement).not.toBe(box);
  });
});

describe("A failing builder section stays in its tab (KOBE-982)", () => {
  it("shows the error in that tab; the other sections keep working", async () => {
    forbidNativeConfirm();
    vi.stubGlobal("EventSource", QuietEventSource);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    testTab.fail = true;
    const draft = {
      id: "d-1",
      name: "report-writer",
      shared: false,
      mine: true,
      owner_user_id: ME.id,
      started_from: "thread",
      parent_ref: null,
      from_conversation: true,
      co_edited: false,
      rev: 4,
      size_bytes: 100,
      file_count: 1,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-10T10:00:00Z",
      updated_by: ME.id,
    };
    const md =
      "---\nname: report-writer\ndescription: Writes reports. Use when asked.\n---\nBe brief.\n";
    stubApi({
      "GET /v1/skills/drafts/d-1": [
        200,
        { draft, files: [{ path: "SKILL.md", size: 80, kind: "text", updated_at: "x" }] },
      ],
      "GET /v1/skills/drafts/d-1/files/SKILL.md": [200, new TextEncoder().encode(md)],
      "GET /v1/skills/drafts/d-1/scan": [
        200,
        { rev: 4, verdict: "pass", findings: [], scripts: [], skipped: [] },
      ],
    } as Parameters<typeof stubApi>[0]);
    render(
      <SkillBuilderTab
        teamId={TEAM.id}
        draftId="d-1"
        titleId="builder-title"
        onTitle={() => {}}
        onClose={() => {}}
        loadAccess={async () => ({
          ok: true,
          status: 200,
          data: {
            console: "team",
            user: ME,
            team: TEAM,
            role: "contributor",
            permissions: ["team.personal.create"],
          },
        })}
      />,
    );
    const user = userEvent.setup();
    const tabs = within(await screen.findByRole("tablist", { name: "Skill builder" }));
    await user.click(tabs.getByRole("tab", { name: "Test" }));
    const panel = screen.getByRole("tabpanel", { name: "Test" });
    expect(within(panel).getByRole("alert").textContent).toMatch(
      /The Test section could not be shown/,
    );
    // The builder itself is still there: another section opens and works.
    expect(screen.getByRole("heading", { name: "report-writer" })).toBeDefined();
    await user.click(tabs.getByRole("tab", { name: "Files" }));
    expect(await screen.findByLabelText("Instructions (SKILL.md body)")).toBeDefined();
    // Try again shows the section once it no longer fails.
    testTab.fail = false;
    await user.click(tabs.getByRole("tab", { name: "Test" }));
    await user.click(within(panel).getByRole("button", { name: "Try again" }));
    expect(await within(panel).findByRole("heading", { name: "Test" })).toBeDefined();
    // The button is gone: the focus is on the section, not lost to the page.
    expect(document.activeElement).toBe(panel.querySelector('[data-builder-section="Test"]'));
    quiet.mockRestore();
  });
});
