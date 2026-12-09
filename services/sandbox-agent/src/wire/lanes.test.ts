import { describe, expect, it } from "vitest";
import type { OutboundFrame } from "./encode.js";
import { laneOf } from "./lanes.js";

const RUN = "11111111-1111-4111-8111-111111111111";
const THREAD = "22222222-2222-4222-8222-222222222222";

describe("laneOf (KOBE-953)", () => {
  it("puts a policy check and a tool's requests in the control lane", () => {
    const check = {
      v: 1,
      type: "policy.check",
      request_id: "pc_1",
      run_id: RUN,
      thread_id: THREAD,
      tool_call_id: "c1",
      tool: "propose_file_edit",
      input: {},
    } as OutboundFrame;
    expect(laneOf(check)).toBe("control");
    const propose = {
      v: 1,
      type: "file.edit_propose",
      request_id: "r1",
      run_id: RUN,
      thread_id: THREAD,
      tool_call_id: "c1",
      tool: "propose_file_edit",
      input: { path: "a.md", content: "x", summary: "s" },
    } as OutboundFrame;
    expect(laneOf(propose)).toBe("control");
  });

  it("puts the wire's own frames in the control lane", () => {
    expect(laneOf({ v: 1, type: "ping", nonce: "n" } as OutboundFrame)).toBe("control");
    expect(laneOf({ v: 1, type: "pong", nonce: "n" } as OutboundFrame)).toBe("control");
    expect(laneOf({ v: 1, type: "session.renew", token: "t" } as OutboundFrame)).toBe("control");
  });

  it("keeps events and frames ordered against them in the bulk lane", () => {
    const event = {
      v: 1,
      type: "pi.event",
      run_id: RUN,
      thread_id: THREAD,
      seq: 1,
      event: { type: "tool_execution_start", toolCallId: "c1" },
    } as unknown as OutboundFrame;
    expect(laneOf(event)).toBe("bulk");
    const exited = { v: 1, type: "pi.exited", thread_id: THREAD } as unknown as OutboundFrame;
    expect(laneOf(exited)).toBe("bulk");
  });
});
