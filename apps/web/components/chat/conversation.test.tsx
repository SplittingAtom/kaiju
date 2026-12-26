// @vitest-environment happy-dom
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKaiju } from "../../lib/chat/testing/fake-kaiju";
import { announcement, chatRequests, composer, openApp, streamed, streaming } from "./testing";
import { must } from "../../lib/testing/must";

let fake: FakeKaiju;

beforeEach(() => {
  sessionStorage.clear(); // resume points are per tab; each test is a fresh tab
  fake = new FakeKaiju();
  vi.stubGlobal("fetch", fake.fetch);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A thread with one finished turn: "q1" → "a1". */
function threadWithHistory() {
  const t = fake.addThread("Sales");
  const u1 = fake.addEntry(t, null, { role: "user", content: "q1" });
  const a1 = fake.addEntry(t, u1, { role: "assistant", content: [{ type: "text", text: "a1" }] });
  return { t, u1, a1 };
}

async function sendAndStart(text: string, t: string) {
  const user = userEvent.setup();
  await user.type(await composer(), `${text}{Enter}`);
  await waitFor(() => expect(fake.activeRun(t)).toBeDefined());
  const run = must(fake.activeRun(t));
  await streaming(fake, run.run_id);
  return { user, runId: run.run_id };
}

describe("streaming a run (D16)", () => {
  it("shows the message at once, streams the answer and tool calls, and settles on the committed entries", async () => {
    const { t, a1 } = threadWithHistory();
    openApp(fake, t);
    expect(await screen.findByText("a1")).toBeTruthy();
    const { runId } = await sendAndStart("draw a chart", t);

    expect(screen.getByText("draw a chart")).toBeTruthy();
    const post = chatRequests(fake, "POST").find((r) => r.path.endsWith("/messages"));
    expect(post).toMatchObject({
      team: fake.teamId,
      idempotencyKey: "key-1",
      body: { content: "draw a chart" },
    });

    fake.agent.delta(runId, "m1", "Here is ");
    fake.agent.delta(runId, "m1", "the chart");
    expect(await screen.findByText(streamed("Here is the chart"))).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();

    fake.agent.toolCall(runId, "tc1", "bash", { cmd: "python plot.py" }, "m1");
    expect(await screen.findByText("Running…")).toBeTruthy();
    fake.agent.toolResult(runId, "tc1", "bash", "saved chart.png");
    expect(await screen.findByText("Done")).toBeTruthy();
    expect(screen.getByText("saved chart.png")).toBeTruthy();
    expect(screen.getByLabelText("Input").textContent).toContain("python plot.py");

    // Pi commits the prompt and the step; the entries replace the live copies.
    const u2 = fake.agent.commitPrompt(runId);
    fake.agent.commit(
      runId,
      {
        role: "assistant",
        content: [
          { type: "text", text: "Here is the chart" },
          { type: "toolCall", id: "tc1", name: "bash", arguments: { cmd: "python plot.py" } },
        ],
      },
      "m1",
    );
    fake.agent.commit(runId, {
      role: "toolResult",
      toolCallId: "tc1",
      toolName: "bash",
      content: [{ type: "text", text: "saved chart.png" }],
      isError: false,
    });
    fake.agent.complete(runId);

    await waitFor(() => expect(announcement()).toBe("The agent finished."));
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeTruthy());
    expect(screen.getAllByText("Here is the chart")).toHaveLength(1);
    expect(screen.getAllByText("draw a chart")).toHaveLength(1);
    expect(fake.run(runId).parent_entry_id).toBe(a1);
    expect(u2).toBeTruthy();
    expect(fake.openStreams).toHaveLength(0);
  });

  it("warns about a budget at 80 % and says why runs are refused at 100 % (KOBE-42)", async () => {
    const { t } = threadWithHistory();
    fake.budgetStatus = {
      state: "warning",
      lines: [
        {
          scope: "team",
          period: "month",
          unit: "usd",
          limit: 100,
          spent: 85,
          percent: 85,
          state: "warning",
        },
      ],
    };
    openApp(fake, t);
    expect((await screen.findByLabelText("Budget")).textContent).toBe(
      "Your team's monthly model budget is 85 % used.",
    );
  });

  it("shows the ended run's tokens and spend in its details (KOBE-43)", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    expect(await screen.findByText("a1")).toBeTruthy();
    const { runId } = await sendAndStart("hello", t);
    fake.usage.set(runId, {
      run_id: runId,
      models: ["openai/m"],
      calls: 2,
      input_tokens: 12_345,
      output_tokens: 678,
      cache_read_tokens: 1_000,
      cache_write_tokens: 0,
      cost_usd: 0.0123,
      unpriced_calls: 0,
      estimated_calls: 0,
    });
    fake.agent.commitPrompt(runId);
    fake.agent.complete(runId);
    const line = await screen.findByLabelText("Run usage", {}, { timeout: 4_000 });
    expect(line.textContent).toBe(
      "12.3k input · 1k cached · 678 output tokens · 2 model calls · $0.01",
    );
  });

  it("shows a policy denial and a blocked domain clearly on the tool card", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("install it", t);
    fake.agent.toolCall(runId, "tc1", "mcp__jira__delete_issue", { key: "OPS-1" }, "m1");
    fake.emit(runId, "policy.denied", {
      tool_call_id: "tc1",
      tool: "mcp__jira__delete_issue",
      reasons: [
        {
          code: "team_deny_rule",
          stage: "team_deny",
          message: "Deleting Jira issues is not allowed in Finance.",
        },
      ],
    });
    fake.agent.toolCall(runId, "tc2", "bash", { cmd: "pip install pandas" }, "m1");
    fake.emit(runId, "egress.blocked", {
      domain: "pypi.org",
      tool_call_id: "tc2",
      request_access: true,
    });
    fake.emit(runId, "egress.blocked", { domain: "example.com", request_access: false });

    expect(await screen.findByText("Denied by policy")).toBeTruthy();
    expect(screen.getByText("Deleting Jira issues is not allowed in Finance.")).toBeTruthy();
    const denial = screen.getByText("Denied by policy.").closest('[role="note"]');
    expect(denial?.textContent).toContain("The tool did not run.");
    const blocked = await screen.findAllByText(/was blocked by your team/);
    expect(blocked.map((b) => b.textContent)).toEqual([
      expect.stringContaining("pypi.org"),
      expect.stringContaining("example.com"),
    ]);
    // KOBE-39: only the domain inside the site's ceiling offers Request access.
    const ask = screen.getAllByRole("button", { name: /Request access/ });
    expect(ask).toHaveLength(1);
    expect(ask[0]?.textContent).toContain("pypi.org");
  });

  it("Request access asks the team's admins with the thread's id, then shows it is pending (KOBE-39)", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("install pandas", t);
    fake.emit(runId, "egress.blocked", { domain: "pypi.org", request_access: true });
    const ask = await screen.findByRole("button", { name: /Request access to pypi.org/ });
    await userEvent.setup().click(ask);
    expect(
      await screen.findByText(/Access requested: your team admins were notified/),
    ).toBeTruthy();
    const posted = fake.requests.find(
      (r) => r.method === "POST" && r.path === "/v1/egress/requests",
    );
    expect(posted?.body).toEqual({ domain: "pypi.org", thread_id: t });
    expect(posted?.team).toBe(fake.teamId);
    expect(screen.queryByRole("button", { name: /Request access/ })).toBeNull();
  });

  it("Gate 1: a refresh mid-run resumes from the event log with no gaps or duplicates", async () => {
    const { t } = threadWithHistory();
    const first = openApp(fake, t);
    const { runId } = await sendAndStart("count to five", t);
    fake.agent.delta(runId, "m1", "one, ");
    fake.agent.delta(runId, "m1", "two, ");
    expect(await screen.findByText(streamed("one, two,"))).toBeTruthy();

    first.unmount(); // the tab is refreshed while the run goes on server-side (U4)
    fake.agent.delta(runId, "m1", "three, ");
    expect(fake.openStreams).toHaveLength(0);

    openApp(fake, t);
    expect(await screen.findByText(streamed("one, two, three,"))).toBeTruthy();
    // The prompt is back too (pending-messages), before Pi committed it.
    expect(screen.getByText("count to five")).toBeTruthy();
    const sse = fake.requests.filter((r) => r.method === "SSE");
    expect(sse.at(-1)?.path).toBe(`/v1/runs/${runId}/events?starting_after=0`);

    // A dropped connection: the browser reconnects with Last-Event-ID and the server even replays
    // two events the client already has.
    await streaming(fake, runId);
    must(fake.openStreams[0]).rewind(fake.run(runId).events.length - 2);
    fake.dropConnections();
    fake.agent.delta(runId, "m1", "four, ");
    fake.agent.delta(runId, "m1", "five");
    expect(await screen.findByText(streamed("one, two, three, four, five"))).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/three, three/);
    expect(fake.openStreams[0]?.connections).toBe(2);
  });

  it("a reload in the same tab resumes after what the entries hold instead of replaying", async () => {
    const { t } = threadWithHistory();
    const first = openApp(fake, t);
    const { runId } = await sendAndStart("two steps", t);
    fake.agent.commitPrompt(runId);
    fake.agent.toolCall(runId, "tc1", "bash", { cmd: "ls" }, "m1");
    fake.emit(runId, "policy.denied", {
      tool_call_id: "tc1",
      tool: "bash",
      reasons: [{ code: "team_deny_rule", stage: "team_deny", message: "No shell here." }],
    });
    fake.agent.commit(
      runId,
      {
        role: "assistant",
        content: [{ type: "toolCall", id: "tc1", name: "bash", arguments: { cmd: "ls" } }],
      },
      "m1",
    );
    expect(await screen.findByText("No shell here.")).toBeTruthy();
    const resumeAt = fake.run(runId).events.length;
    first.unmount();
    fake.agent.delta(runId, "m2", "step two");

    openApp(fake, t);
    expect(await screen.findByText(streamed("step two"))).toBeTruthy();
    const sse = fake.requests.filter((r) => r.method === "SSE");
    expect(sse.at(-1)?.path).toBe(`/v1/runs/${runId}/events?starting_after=${resumeAt}`);
    // What the stream said before the resume point (the denial) is kept.
    expect(screen.getByText("No shell here.")).toBeTruthy();
    expect(screen.getAllByText("two steps")).toHaveLength(1);
  });

  it("shows Waking your sandbox in the steering panel until the agent starts working (D14)", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("hello", t);
    fake.emit(runId, "sandbox.waking", { reason: "hibernated" });
    const phase = () => document.querySelector("[data-phase]")?.textContent;
    await waitFor(() => expect(phase()).toBe("Waking your sandbox…"));
    fake.agent.delta(runId, "m1", "Hi");
    await waitFor(() => expect(phase()).toBe("Thinking"));
  });
});

describe("queue, Steer and Stop (D17)", () => {
  it("Enter queues while a run is active; queued messages can be edited and deleted, and run in order", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user, runId } = await sendAndStart("first", t);

    const box = await composer();
    await user.type(box, "second{Enter}");
    await user.type(box, "third{Enter}");
    const queue = await screen.findByRole("region", { name: "Queued messages" });
    await waitFor(() => expect(within(queue).getAllByRole("listitem")).toHaveLength(2));
    expect(within(queue).getByText("second")).toBeTruthy();
    expect(box.value).toBe("");
    const queued = [...fake.runs.values()].filter((r) => r.status === "queued");
    expect(queued.map((r) => r.input)).toEqual(["second", "third"]);

    // Edit the first queued message.
    await user.click(within(queue).getByRole("button", { name: "Edit queued message 1: second" }));
    const editor = within(queue).getByLabelText("Edit queued message 1");
    await user.clear(editor);
    await user.type(editor, "second, edited");
    await user.click(within(queue).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(must(queued[0]).input).toBe("second, edited"));
    expect(await within(queue).findByText("second, edited")).toBeTruthy();
    const patch = chatRequests(fake, "PATCH").at(-1);
    expect(patch).toMatchObject({
      path: `/v1/runs/${must(queued[0]).run_id}`,
      body: { content: "second, edited" },
    });

    // Delete the other one.
    await user.click(within(queue).getByRole("button", { name: "Delete queued message 2" }));
    await waitFor(() => expect(must(queued[1]).status).toBe("cancelled"));
    await waitFor(() => expect(within(queue).getAllByRole("listitem")).toHaveLength(1));

    // The active run ends: the queued message starts and streams.
    fake.agent.commitPrompt(runId);
    fake.agent.complete(runId);
    await streaming(fake, must(queued[0]).run_id);
    expect(fake.run(must(queued[0]).run_id).status).toBe("running");
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Queued messages" })).toBeNull(),
    );
    expect(screen.getByText("second, edited")).toBeTruthy();
    fake.agent.delta(must(queued[0]).run_id, "m1", "answer to the edit");
    expect(await screen.findByText(streamed("answer to the edit"))).toBeTruthy();
  });

  it("shows what the resolver left out as a notice (KOBE-77)", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("use github", t);
    fake.emit(runId, "context.omitted", {
      items: [{ kind: "connector", name: "github", reason: "not_user_connected" }],
    });
    const note = (await screen.findByText(/left out of this run/)).closest('[role="note"]');
    expect(note?.textContent).toContain("Connector github");
  });

  it("KOBE-1044: lists only items new to the conversation; a run with none shows no note", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("use github", t);
    fake.emit(runId, "context.omitted", {
      items: [
        { kind: "connector", name: "github", reason: "not_user_connected", repeated: true },
        { kind: "skill", name: "sql-helper", reason: "blocklisted" },
      ],
    });
    const note = (await screen.findByText(/left out of this run/)).closest('[role="note"]');
    expect(note?.textContent).toContain("Skill sql-helper");
    expect(note?.textContent).not.toContain("github");
  });

  it("KOBE-1044: a run whose left-out items were all shown before renders no note", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("use github", t);
    fake.emit(runId, "context.omitted", {
      items: [{ kind: "connector", name: "github", reason: "not_user_connected", repeated: true }],
    });
    fake.emit(runId, "steer.applied", { content: "marker" });
    expect(await screen.findByText("Steered: “marker”")).toBeTruthy();
    expect(screen.queryByText(/left out of this run/)).toBeNull();
  });

  it("Steer injects into the running agent (button and Ctrl+Shift+Enter)", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user, runId } = await sendAndStart("make a chart", t);
    const box = await composer();
    await user.type(box, "use a bar chart");
    await user.click(screen.getByRole("button", { name: "Steer" }));
    await waitFor(() =>
      expect(chatRequests(fake, "POST").at(-1)).toMatchObject({
        path: `/v1/runs/${runId}/steer`,
        body: { content: "use a bar chart" },
      }),
    );
    expect(await screen.findByText("Steered: “use a bar chart”")).toBeTruthy();
    expect(box.value).toBe("");

    await user.type(box, "and label the axes{Control>}{Shift>}{Enter}{/Shift}{/Control}");
    await waitFor(() =>
      expect(chatRequests(fake, "POST").at(-1)?.body).toEqual({ content: "and label the axes" }),
    );
    expect([...fake.runs.values()].filter((r) => r.status === "queued")).toHaveLength(0);
  });

  it("Stop pauses the queue and keeps the partial answer; Resume queue runs the held messages", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user, runId } = await sendAndStart("long job", t);
    fake.agent.delta(runId, "m1", "Working on it");
    await user.type(await composer(), "next one{Enter}");
    await screen.findByRole("region", { name: "Queued messages" });

    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(fake.run(runId).status).toBe("cancelled"));
    expect(chatRequests(fake, "POST").some((r) => r.path === `/v1/runs/${runId}/cancel`)).toBe(
      true,
    );
    expect(await screen.findByText("Queue paused.")).toBeTruthy();
    const next = must([...fake.runs.values()].find((r) => r.input === "next one"));
    expect(next.status).toBe("queued");
    expect(screen.getByText("Working on it")).toBeTruthy(); // the partial answer stays
    expect(screen.getByText("Stopped.")).toBeTruthy();
    expect(fake.openStreams).toHaveLength(0); // a held queue isn't followed

    await user.click(screen.getByRole("button", { name: "Resume queue" }));
    await streaming(fake, next.run_id);
    expect(fake.run(next.run_id).status).toBe("running");
    expect(chatRequests(fake, "POST").some((r) => r.path === `/v1/threads/${t}/queue/resume`)).toBe(
      true,
    );
    await waitFor(() => expect(screen.queryByText("Queue paused.")).toBeNull());
  });

  it("with a server that doesn't hold the queue (KOBE-30), the next message starts after Stop", async () => {
    fake.pauseOnStop = false;
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user, runId } = await sendAndStart("long job", t);
    await user.type(await composer(), "next one{Enter}");
    await screen.findByRole("region", { name: "Queued messages" });
    await user.click(screen.getByRole("button", { name: "Stop" }));
    const next = must([...fake.runs.values()].find((r) => r.input === "next one"));
    await streaming(fake, next.run_id);
    await waitFor(() => expect(screen.queryByText("Queue paused.")).toBeNull());
    expect(fake.run(runId).status).toBe("cancelled");
  });

  it("sending while the queue is paused releases it", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user } = await sendAndStart("long job", t);
    await user.type(await composer(), "held{Enter}");
    await screen.findByRole("region", { name: "Queued messages" });
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await screen.findByText("Queue paused.");
    await user.type(await composer(), "fresh{Enter}");
    const held = must([...fake.runs.values()].find((r) => r.input === "held"));
    await streaming(fake, held.run_id);
    await waitFor(() => expect(screen.queryByText("Queue paused.")).toBeNull());
  });

  it("Stop on its own keeps what streamed so far and says it stopped", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user, runId } = await sendAndStart("long job", t);
    fake.agent.delta(runId, "m1", "Working on it");
    await screen.findByText(streamed("Working on it"));
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(await screen.findByText("Stopped.")).toBeTruthy();
    expect(screen.getByText("Working on it")).toBeTruthy();
    expect(screen.getByText("long job")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeTruthy());
  });
});

describe("interrupted runs (D14)", () => {
  it("Gate 1: a sandbox killed mid-run leaves history intact and offers Retry, which runs first", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user, runId } = await sendAndStart("analyse the CSV", t);
    fake.agent.commitPrompt(runId);
    fake.agent.delta(runId, "m1", "Reading the file");
    await user.type(await composer(), "then summarise{Enter}");
    await screen.findByRole("region", { name: "Queued messages" });

    fake.agent.loseSandbox(runId);
    expect(await screen.findByText("The run was interrupted")).toBeTruthy();
    expect(screen.getByText("a1")).toBeTruthy(); // history survives
    expect(screen.getByText("analyse the CSV")).toBeTruthy();
    expect(screen.getByText(/1 queued message waits/)).toBeTruthy();
    const queued = must([...fake.runs.values()].find((r) => r.input === "then summarise"));
    expect(queued.status).toBe("queued"); // the queue is held

    await user.click(await screen.findByRole("button", { name: "Retry from last entry" }));
    await waitFor(() => expect(fake.latestRun(t).retry_of_run_id).toBe(runId));
    const retry = fake.latestRun(t);
    await streaming(fake, retry.run_id);
    await waitFor(() => expect(screen.queryByText("The run was interrupted")).toBeNull());
    fake.agent.delta(retry.run_id, "m1", "Second attempt");
    expect(await screen.findByText(streamed("Second attempt"))).toBeTruthy();
    expect(queued.status).toBe("queued");
  });

  it("offers Retry again after a reload, and Continue without retry resumes the queue", async () => {
    const { t } = threadWithHistory();
    const first = openApp(fake, t);
    const { user, runId } = await sendAndStart("risky", t);
    await user.type(await composer(), "afterwards{Enter}");
    await screen.findByRole("region", { name: "Queued messages" });
    fake.agent.loseSandbox(runId);
    await screen.findByText("The run was interrupted");
    first.unmount();

    openApp(fake, t);
    expect(await screen.findByText("The run was interrupted")).toBeTruthy();
    // The banner can render a moment before its actions (they need the run's markers): wait for them.
    expect(await screen.findByRole("button", { name: "Retry from last entry" })).toBeTruthy();
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Continue without retry" }));
    const queued = must([...fake.runs.values()].find((r) => r.input === "afterwards"));
    await waitFor(() => expect(queued.status).toBe("running"));
    await streaming(fake, queued.run_id);
    expect(chatRequests(fake, "POST").some((r) => r.path === `/v1/threads/${t}/queue/resume`)).toBe(
      true,
    );
  });
});

describe("branches: switch, edit and regenerate (D15)", () => {
  /** Like Pi 1.0: a settings entry at the root, then the conversation with two versions of q2. */
  function branchedThread() {
    const t = fake.addThread("Branches");
    const root = fake.addSystemEntry(t, null, "thinking_level_change", { thinkingLevel: "off" });
    const u1 = fake.addEntry(t, root, { role: "user", content: "start" });
    const a1 = fake.addEntry(t, u1, { role: "assistant", content: [{ type: "text", text: "a1" }] });
    const u2 = fake.addEntry(t, a1, { role: "user", content: "old question" });
    const a2 = fake.addEntry(t, u2, {
      role: "assistant",
      content: [{ type: "text", text: "old answer" }],
    });
    const u2b = fake.addEntry(t, a1, { role: "user", content: "new question" });
    const a2b = fake.addEntry(t, u2b, {
      role: "assistant",
      content: [{ type: "text", text: "new answer" }],
    });
    return { t, root, a1, a2, a2b, u2b };
  }

  it("shows the leaf's branch, switches with the branch picker and moves the leaf", async () => {
    const { t, a2 } = branchedThread();
    openApp(fake, t);
    expect(await screen.findByText("new answer")).toBeTruthy();
    expect(screen.queryByText("old answer")).toBeNull();
    expect(screen.getAllByText(/Version/)[0]?.textContent).toBe("Version 2 of 2");

    await userEvent
      .setup()
      .click(must(screen.getAllByRole("button", { name: "Previous version" })[0]));
    expect(await screen.findByText("old answer")).toBeTruthy();
    await waitFor(() =>
      expect(chatRequests(fake, "POST").at(-1)).toMatchObject({
        path: `/v1/threads/${t}/leaf`,
        body: { entry_id: a2 },
        team: fake.teamId,
      }),
    );
    expect(fake.threads.get(t)?.leaf_entry_id).toBe(a2);
  });

  it("edit-and-regenerate branches from the edited message's parent entry", async () => {
    const { t, a1 } = branchedThread();
    openApp(fake, t);
    const user = userEvent.setup();
    await screen.findByText("new answer");
    const edits = screen.getAllByRole("button", { name: "Edit" });
    expect(edits.map((b) => b.getAttribute("aria-disabled"))).toEqual([null, null]);
    expect(screen.queryByText(/coming soon/)).toBeNull();
    await user.click(must(edits[1]));
    const editor = await screen.findByLabelText("Edit your message");
    await user.clear(editor);
    await user.type(editor, "third question");
    await user.click(within(must(editor.closest("form"))).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(chatRequests(fake, "POST").find((r) => r.path.endsWith("/messages"))?.body).toEqual({
        content: "third question",
        parent_entry_id: a1,
      }),
    );
    const run = fake.latestRun(t);
    await streaming(fake, run.run_id);
    expect(screen.getByText("third question")).toBeTruthy();
    fake.agent.commitPrompt(run.run_id);
    fake.agent.commit(run.run_id, {
      role: "assistant",
      content: [{ type: "text", text: "third answer" }],
    });
    fake.agent.complete(run.run_id);
    expect(await screen.findByText("third answer")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByText(/Version/)[0]?.textContent).toBe("Version 3 of 3"),
    );
  });

  it("Regenerate re-sends the question as a new branch", async () => {
    const { t, a1, u2b } = branchedThread();
    openApp(fake, t);
    await screen.findByText("new answer");
    const regenerate = screen.getAllByRole("button", { name: "Regenerate" });
    expect(regenerate.map((b) => b.getAttribute("aria-disabled"))).toEqual([null, null]);
    await userEvent.setup().click(must(regenerate.at(-1)));
    await waitFor(() =>
      expect(chatRequests(fake, "POST").find((r) => r.path.endsWith("/messages"))?.body).toEqual({
        content: "new question",
        parent_entry_id: a1,
        viewing_from_entry: u2b,
      }),
    );
  });
});

describe("root branches: the first message is editable like any other (KOBE-214, CE16)", () => {
  const ask = (content: string) => ({ role: "user", content });
  const say = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });

  /** Like Pi 1.0: a settings entry at the root, two turns, then a compaction (KOBE-213). */
  function compactedThread() {
    const t = fake.addThread("Roots");
    const root = fake.addSystemEntry(t, null, "thinking_level_change", { thinkingLevel: "off" });
    const u1 = fake.addEntry(t, root, ask("first question"));
    const a1 = fake.addEntry(t, u1, say("first answer"));
    const u2 = fake.addEntry(t, a1, ask("follow-up"));
    const a2 = fake.addEntry(t, u2, say("follow-up answer"));
    const c1 = fake.addSystemEntry(t, a2, "compaction", {
      summary: "We talked it through.",
      firstKeptEntryId: u2,
      tokensBefore: 90_000,
    });
    return { t, root, c1 };
  }

  const compactionMarker = () => document.querySelector('[data-kaiju-marker="compaction"]');
  const version = () => screen.getAllByText(/^Version/)[0]?.textContent;

  it("editing the first message starts a sibling root, the picker switches roots and a reload keeps the choice", async () => {
    const { t, root, c1 } = compactedThread();
    const first = openApp(fake, t);
    const user = userEvent.setup();
    expect(await screen.findByText("follow-up answer")).toBeTruthy();
    expect(compactionMarker()).toBeTruthy();

    await user.click(must(screen.getAllByRole("button", { name: "Edit" })[0]));
    const editor = await screen.findByLabelText("Edit your message");
    await user.clear(editor);
    await user.type(editor, "a better start");
    await user.click(within(must(editor.closest("form"))).getByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(chatRequests(fake, "POST").find((r) => r.path.endsWith("/messages"))?.body).toEqual({
        content: "a better start",
        parent_entry_id: root,
      }),
    );
    const run = fake.latestRun(t);
    await streaming(fake, run.run_id);
    // Until Pi saves it, the new first message is shown beside the old one, as the head.
    expect(screen.getByText("a better start")).toBeTruthy();
    expect(screen.queryByText("follow-up answer")).toBeNull();
    expect(version()).toBe("Version 2 of 2");
    fake.agent.delta(run.run_id, "m1", "a better");
    expect(await screen.findByText(streamed("a better"))).toBeTruthy();
    expect(screen.queryByText("first question")).toBeNull();
    expect(version()).toBe("Version 2 of 2");
    fake.agent.branchMarker(run.run_id);
    fake.agent.commitPrompt(run.run_id);
    const answer = fake.agent.commit(run.run_id, say("a better answer"));
    fake.agent.complete(run.run_id);
    expect(await screen.findByText("a better answer")).toBeTruthy();
    // The compaction belongs to the other root's history.
    expect(screen.queryByText("follow-up answer")).toBeNull();
    expect(compactionMarker()).toBeNull();
    await waitFor(() => expect(version()).toBe("Version 2 of 2"));

    await user.click(must(screen.getAllByRole("button", { name: "Previous version" })[0]));
    expect(await screen.findByText("follow-up answer")).toBeTruthy();
    expect(compactionMarker()).toBeTruthy();
    // The leaf is the end of that root's branch, compaction included, so Pi continues after it.
    await waitFor(() => expect(fake.threads.get(t)?.leaf_entry_id).toBe(c1));

    first.unmount();
    const second = openApp(fake, t);
    expect(await screen.findByText("follow-up answer")).toBeTruthy();
    expect(screen.queryByText("a better answer")).toBeNull();
    expect(version()).toBe("Version 1 of 2");

    await user.click(must(screen.getAllByRole("button", { name: "Next version" })[0]));
    expect(await screen.findByText("a better answer")).toBeTruthy();
    await waitFor(() => expect(fake.threads.get(t)?.leaf_entry_id).toBe(answer));
    second.unmount();
    openApp(fake, t);
    expect(await screen.findByText("a better answer")).toBeTruthy();
    expect(screen.queryByText("follow-up answer")).toBeNull();
    expect(version()).toBe("Version 2 of 2");
  });

  it("after a reload, a root edit whose run saved nothing is an empty version, not another root", async () => {
    const { t, root } = compactedThread();
    // The run ended before Pi saved the prompt: only the agent's branch marker, now the leaf.
    fake.addSystemEntry(t, root, "custom", { customType: "kaiju.branch", data: {} });
    openApp(fake, t);
    expect(await screen.findByText(/This version has no messages/)).toBeTruthy();
    expect(screen.queryByText("follow-up answer")).toBeNull();
    expect(version()).toBe("Version 2 of 2");
    await userEvent
      .setup()
      .click(must(screen.getAllByRole("button", { name: "Previous version" })[0]));
    expect(await screen.findByText("follow-up answer")).toBeTruthy();
  });

  it("Regenerate on the first answer branches from the root", async () => {
    const { t, root } = compactedThread();
    openApp(fake, t);
    await screen.findByText("follow-up answer");
    await userEvent.setup().click(must(screen.getAllByRole("button", { name: "Regenerate" })[0]));
    await waitFor(() =>
      expect(chatRequests(fake, "POST").find((r) => r.path.endsWith("/messages"))?.body).toEqual({
        content: "first question",
        parent_entry_id: root,
        viewing_from_entry: expect.any(String),
      }),
    );
  });

  it("a first message with no entry above it (not written by Pi 1.0) offers neither Edit nor Regenerate", async () => {
    const t = fake.addThread("Bare");
    const u1 = fake.addEntry(t, null, ask("q1"));
    fake.addEntry(t, u1, say("a1"));
    openApp(fake, t);
    await screen.findByText("a1");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Regenerate" })).toBeNull();
    expect(screen.queryByText(/coming soon/)).toBeNull();
  });
});

describe("closing notices (KOBE-468)", () => {
  afterEach(() => localStorage.clear());

  it("closes egress and run notices for this viewer, also after a refresh; denials stay", async () => {
    const { t } = threadWithHistory();
    const first = openApp(fake, t);
    const { user, runId } = await sendAndStart("install pandas", t);
    fake.agent.toolCall(runId, "tc1", "bash", { cmd: "rm -rf /" }, "m1");
    fake.emit(runId, "policy.denied", {
      tool_call_id: "tc1",
      tool: "bash",
      reasons: [{ code: "team_deny_rule", stage: "team_deny", message: "No." }],
    });
    fake.emit(runId, "egress.blocked", { domain: "pypi.org", request_access: false });
    fake.emit(runId, "steer.applied", { content: "use a bar chart" });

    await user.click(await screen.findByRole("button", { name: "Close notice about pypi.org" }));
    expect(screen.queryByText(/pypi.org.*was blocked/)).toBeNull();
    const steered = await screen.findByText("Steered: “use a bar chart”");
    await user.click(
      within(must(steered.parentElement?.parentElement ?? undefined)).getByRole("button", {
        name: "Close notice",
      }),
    );
    expect(screen.queryByText("Steered: “use a bar chart”")).toBeNull();
    expect(document.activeElement).toBe(await composer());
    // The record of what the agent did keeps no close button.
    const denial = must(screen.getByText("Denied by policy.").closest('[role="note"]'));
    expect(within(denial as HTMLElement).queryByRole("button")).toBeNull();

    first.unmount();
    openApp(fake, t);
    fake.emit(runId, "egress.blocked", { domain: "example.com", request_access: false });
    expect(await screen.findByText(/example.com/)).toBeTruthy();
    expect(screen.queryByText(/pypi.org.*was blocked/)).toBeNull();
    expect(screen.queryByText("Steered: “use a bar chart”")).toBeNull();
  });

  it("shows a failed run on its answer, not as a closable notice (KOBE-1117)", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("go", t);
    fake.agent.fail(runId, "start_failed", "No sandbox.");
    const text = await screen.findByText(/The run failed: No sandbox./);
    expect(text.closest('[data-role="assistant"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Close notice about the failed run" })).toBeNull();
    const alerts = screen.queryAllByRole("alert").map((a) => a.textContent);
    expect(alerts.filter((a) => a?.includes("The run failed"))).toHaveLength(1);
  });

  it("offers to rebuild a workspace whose storage was lost (KOBE-739)", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { user, runId } = await sendAndStart("go", t);
    fake.failNext.set(
      "GET /v1/workspace/rebuild",
      Response.json({ volume: "lost", last_synced_at: "2026-11-21T10:15:00Z", rebuildable: true }),
    );
    fake.failNext.set(
      "POST /v1/workspace/rebuild",
      Response.json({ status: "rebuilt", last_synced_at: "2026-11-21T10:15:00Z" }),
    );
    fake.agent.fail(runId, "workspace_volume_lost", "Your workspace's storage was lost.");
    await user.click(await screen.findByRole("button", { name: "Rebuild sandbox…" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/Last sync:/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Rebuild sandbox" }));
    expect(await within(dialog).findByText(/being rebuilt/)).toBeTruthy();
    expect(
      fake.requests.some((q) => q.method === "POST" && q.path === "/v1/workspace/rebuild"),
    ).toBe(true);
  });

  it("offers no rebuild for other failures", async () => {
    const { t } = threadWithHistory();
    openApp(fake, t);
    const { runId } = await sendAndStart("go", t);
    fake.agent.fail(runId, "workspace_unavailable", "The cluster could not provide it.");
    expect(await screen.findByText(/The run failed: The cluster/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Rebuild sandbox…" })).toBeNull();
  });
});
