// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConnectorTask } from "../../lib/chat/connector-tasks";
import { SentTaskResult } from "./messages";
import { ThreadTasksContext, ToolCardTask, type ThreadTasks } from "./thread-tasks";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const THREAD = "11111111-1111-4111-8111-111111111111";

const task = (over: Partial<ConnectorTask> = {}): ConnectorTask => ({
  id: "22222222-2222-4222-8222-222222222222",
  runId: "33333333-3333-4333-8333-333333333333",
  toolCallId: "tc1",
  connectorId: "44444444-4444-4444-8444-444444444444",
  connectorName: "ci",
  tool: "mcp__ci__build",
  state: "working",
  statusMessage: "Step 2 of 3",
  failure: null,
  resumedRunId: null,
  createdAt: "2026-12-18T00:00:00.000Z",
  expiresAt: "2026-12-19T00:00:00.000Z",
  endedAt: null,
  ...over,
});

function withTasks(list: ConnectorTask[], reload = vi.fn()) {
  const value: ThreadTasks = {
    threadId: THREAD,
    teamId: "team",
    byTool: new Map(list.flatMap((t) => (t.toolCallId ? [[t.toolCallId, t] as const] : []))),
    byId: new Map(list.map((t) => [t.id, t] as const)),
    reload,
  };
  return render(
    <ThreadTasksContext value={value}>
      <ToolCardTask toolCallId="tc1" />
    </ThreadTasksContext>,
  );
}

describe("ToolCardTask (KOBE-987)", () => {
  it("shows a running task with the connector's message and a Stop button", () => {
    withTasks([task()]);
    const status = screen.getByRole("status");
    expect(status.getAttribute("data-kaiju-tool-task")).toBe("working");
    expect(status.textContent).toContain("Running as a long task");
    expect(status.textContent).toContain("Step 2 of 3");
    expect(screen.getByRole("button", { name: "Stop task" })).toBeTruthy();
  });

  it("stops the task through the thread's cancel route", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify({ state: "cancelling" }), {
          status: 202,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const reload = vi.fn();
    withTasks([task()], reload);
    fireEvent.click(screen.getByRole("button", { name: "Stop task" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      `/v1/threads/${THREAD}/connector-tasks/22222222-2222-4222-8222-222222222222/cancel`,
    );
    expect(init.method).toBe("POST");
  });

  it("says when a task failed, expired or finished, without Stop", () => {
    withTasks([task({ state: "failed", failure: "task_failed", statusMessage: null })]);
    expect(screen.getByRole("status").textContent).toBe("Failed.");
    expect(screen.queryByRole("button")).toBeNull();
    cleanup();
    withTasks([task({ state: "expired", failure: "expired" })]);
    expect(screen.getByRole("status").textContent).toContain("Expired before it finished");
    cleanup();
    withTasks([task({ state: "completed" })]);
    expect(screen.getByRole("status").textContent).toContain("result was posted below");
  });

  it("shows a task waiting for input as waiting (MCP-4 answers it later)", () => {
    withTasks([task({ state: "input_required", statusMessage: null })]);
    expect(screen.getByRole("status").textContent).toContain("Waiting for input");
  });

  it("shows nothing for a call without a task", () => {
    const { container } = withTasks([]);
    expect(container.textContent).toBe("");
  });
});

describe("SentTaskResult (KOBE-987)", () => {
  it("shows a posted result as the connector task's, not the member's words", () => {
    render(
      <SentTaskResult
        result={{ connector: "ci", tool: "build", status: "completed", text: "Build 42 passed" }}
      />,
    );
    const section = screen.getByRole("region", { name: "Connector task result" });
    expect(section.textContent).toContain("Connector task finished: build (ci)");
    expect(section.textContent).toContain("Build 42 passed");
  });
});
