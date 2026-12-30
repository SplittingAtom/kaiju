import type { KaijuToolsRequest, KaijuToolsResponse } from "@kaiju/protocol";
import {
  askCreateFrameSchema,
  askPollFrameSchema,
  type AskCreateResultFrame,
  type AskPollResultFrame,
} from "@kaiju/protocol/sandbox-wire";
import { describe, expect, it } from "vitest";
import {
  ASK_DISCONNECTED,
  ASK_RUN_ENDED,
  AskBroker,
  MAX_PENDING_ASKS_PER_THREAD,
} from "./ask-broker.js";

const THREAD = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
const RUN = "6c7d8e9f-0a1b-4c2d-9e3f-4a5b6c7d8e9f";
const QID = "0b9d7c1e-2f3a-4b5c-8d6e-7f8091a2b3c4";
const input = { questions: [{ id: "ok", prompt: "Go?", kind: "yes_no" as const }] };
type Create = Extract<KaijuToolsRequest, { op: "ask.create" }>;
type Poll = Extract<KaijuToolsRequest, { op: "ask.poll" }>;
const create = (id = "kt_1"): Create => ({
  id,
  op: "ask.create",
  tool_call_id: "call_1",
  tool: "ask_user",
  input: { ...input, questions: input.questions.map((q) => ({ ...q, required: true })) },
});
const poll = (id = "kt_2"): Poll => ({
  id,
  op: "ask.poll",
  tool_call_id: "call_1",
  question_id: QID,
});

function setup(sendOk = true) {
  const sent: Record<string, unknown>[] = [];
  const replies: KaijuToolsResponse[] = [];
  const broker = new AskBroker({
    send: (frame) => {
      sent.push(frame as unknown as Record<string, unknown>);
      return sendOk;
    },
  });
  return { broker, sent, replies, reply: (r: KaijuToolsResponse) => replies.push(r) };
}

describe("AskBroker (KOBE-1170)", () => {
  it("sends ask.create and ask.poll with the agent's own run and thread, then relays answers", () => {
    const { broker, sent, replies, reply } = setup();
    broker.request(THREAD, RUN, create(), reply);
    broker.request(THREAD, RUN, poll(), reply);
    expect(askCreateFrameSchema.parse(sent[0])).toMatchObject({
      type: "ask.create",
      run_id: RUN,
      thread_id: THREAD,
      tool_call_id: "call_1",
      tool: "ask_user",
    });
    expect(askPollFrameSchema.parse(sent[1])).toMatchObject({ type: "ask.poll", question_id: QID });
    const waiting: AskCreateResultFrame = {
      v: 1,
      type: "ask.create_result",
      request_id: sent[0]?.request_id as string,
      ok: true,
      op: "ask_waiting",
      question_id: QID,
      expires_at: "2026-12-30T12:30:00.000Z",
    };
    const result: AskPollResultFrame = {
      v: 1,
      type: "ask.poll_result",
      request_id: sent[1]?.request_id as string,
      ok: true,
      op: "ask_result",
      question_id: QID,
      result: { status: "skipped" },
    };
    expect(broker.onResult(waiting)).toBe(true);
    expect(broker.onResult(result)).toBe(true);
    expect(broker.onResult(result)).toBe(false); // answered once
    expect(replies).toEqual([
      {
        id: "kt_1",
        ok: true,
        op: "ask_waiting",
        question_id: QID,
        expires_at: waiting.expires_at,
      },
      { id: "kt_2", ok: true, op: "ask_result", question_id: QID, result: { status: "skipped" } },
    ]);
  });

  it("answers disconnected (retried by the tool) when the wire drops or is not ready", () => {
    const down = setup(false);
    down.broker.request(THREAD, RUN, poll(), down.reply);
    expect(down.replies).toEqual([
      { id: "kt_2", ok: false, error: { code: ASK_DISCONNECTED, message: expect.any(String) } },
    ]);
    const up = setup();
    up.broker.request(THREAD, RUN, poll(), up.reply);
    up.broker.failAll("connection to Kaiju server lost");
    expect(up.replies[0]).toMatchObject({ ok: false, error: { code: "disconnected" } });
  });

  it("answers run_ended (not retried) when the run or thread ends, or there is no run", () => {
    const { broker, replies, reply } = setup();
    broker.request(THREAD, RUN, poll("kt_1"), reply);
    broker.request("other-thread", RUN, poll("kt_2"), reply);
    broker.failRun(RUN, "run ended");
    broker.request(THREAD, RUN, poll("kt_3"), reply);
    broker.failThread(THREAD, "channel closed");
    broker.request(THREAD, undefined, poll("kt_4"), reply);
    expect(replies.map((r) => [r.id, !r.ok && r.error.code])).toEqual([
      ["kt_1", ASK_RUN_ENDED],
      ["kt_2", ASK_RUN_ENDED],
      ["kt_3", ASK_RUN_ENDED],
      ["kt_4", ASK_RUN_ENDED],
    ]);
  });

  it("caps requests per thread", () => {
    const { broker, replies, reply } = setup();
    for (let i = 0; i <= MAX_PENDING_ASKS_PER_THREAD; i++) {
      broker.request(THREAD, RUN, poll(`kt_${i}`), reply);
    }
    expect(replies).toEqual([
      {
        id: `kt_${MAX_PENDING_ASKS_PER_THREAD}`,
        ok: false,
        error: { code: "unavailable", message: "too many questions in flight" },
      },
    ]);
  });
});
