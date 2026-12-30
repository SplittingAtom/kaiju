import { describe, expect, it, vi } from "vitest";
import type { ChatApi } from "../api";
import { newLiveRun } from "../live";
import { initialThreadState, type ThreadState } from "../thread-state";
import { sendMessage, type SendPort } from "./send";

/**
 * KOBE-1171 (AU-4): a message while the agent's question waits answers it; the server names the
 * run that asked (`queued: false`), which goes on: its stream and live state stay as they are.
 */
const RUN = "00000000-0000-4000-8000-000000000101";

function port(initial: ThreadState, answer: { runId: string; queued: boolean }) {
  let state = initial;
  const startStream = vi.fn();
  const api = {
    sendMessage: vi.fn(() => Promise.resolve({ ok: true, status: 201, data: answer })),
  } as unknown as ChatApi;
  const p: SendPort = {
    api,
    state: () => state,
    set: (change) => {
      state = change(state);
    },
    busy: (_a, fn) => fn(),
    fail: vi.fn(),
    announce: vi.fn(),
    refresh: vi.fn(() => Promise.resolve()),
    bumpLeafVersion: vi.fn(),
    leafMoved: vi.fn(),
    newKey: () => "k1",
    disposed: () => false,
    ownRun: vi.fn(),
    startStream,
  };
  return { p, startStream, state: () => state };
}

describe("sendMessage while the agent's question waits", () => {
  it("keeps the running run's stream and says the message answers the question", async () => {
    const live = { ...newLiveRun(RUN), started: true, lastSeq: 12 };
    const before: ThreadState = { ...initialThreadState("t"), live };
    const { p, startStream, state } = port(before, { runId: RUN, queued: false });
    expect(await sendMessage(p, "EU, please")).toBe(true);
    expect(startStream).not.toHaveBeenCalled();
    expect(state().live).toBe(live);
    expect(state().sending).toBeUndefined();
    expect(state().announcement).toBe("Message sent. It answers the agent's question.");
  });

  it("an idle thread's send still starts and streams its new run", async () => {
    const { p, startStream } = port(initialThreadState("t"), { runId: RUN, queued: false });
    expect(await sendMessage(p, "Hello")).toBe(true);
    expect(startStream).toHaveBeenCalledWith(RUN);
  });
});
