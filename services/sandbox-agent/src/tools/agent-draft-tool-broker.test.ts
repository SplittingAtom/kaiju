import { describe, expect, it } from "vitest";
import type { KaijuToolsResponse } from "@kaiju/protocol";
import type { AgentDraftToolFrame } from "@kaiju/protocol/sandbox-wire";
import { AgentDraftToolBroker } from "./agent-draft-tool-broker.js";

const RUN = "5b0a3c64-8a5d-4d7e-9a43-2d3b7c0f1e21";
const THREAD = "0f9f4d1e-1c39-4b55-8d0e-6c2b8f1a7d33";
const DRAFT = "7a1e2b3c-4d5e-4f60-8a71-92b3c4d5e6f7";

const request = {
  id: "kt_1",
  op: "agent.draft_tool" as const,
  tool_call_id: "tc_1",
  tool: "read_agent_draft" as const,
  input: { agent_id: DRAFT },
};

function broker(sendOk = true) {
  const sent: AgentDraftToolFrame[] = [];
  const b = new AgentDraftToolBroker({
    send: (frame) => {
      sent.push(frame);
      return sendOk;
    },
  });
  return { b, sent };
}

describe("AgentDraftToolBroker (KOBE-1034)", () => {
  it("sends the call as agent.draft_tool and relays the server's answer once", () => {
    const { b, sent } = broker();
    const replies: KaijuToolsResponse[] = [];
    b.request(THREAD, RUN, request, (r) => replies.push(r));
    expect(sent).toEqual([
      {
        v: 1,
        type: "agent.draft_tool",
        request_id: expect.any(String) as unknown,
        run_id: RUN,
        thread_id: THREAD,
        tool_call_id: "tc_1",
        tool: "read_agent_draft",
        input: { agent_id: DRAFT },
      },
    ]);
    const requestId = sent[0]?.request_id ?? "";
    const result = {
      v: 1 as const,
      type: "agent.draft_tool_result" as const,
      request_id: requestId,
      ok: true as const,
      op: "agent_draft_tool" as const,
      tool: "read_agent_draft" as const,
      result: { rev: 2 },
    };
    expect(b.onResult(result)).toBe(true);
    expect(b.onResult(result)).toBe(false);
    expect(replies).toEqual([
      {
        id: "kt_1",
        ok: true,
        op: "agent_draft_tool",
        tool: "read_agent_draft",
        result: { rev: 2 },
      },
    ]);
  });

  it("refuses without a run, fails when the wire is down and when the run ends", () => {
    const replies: KaijuToolsResponse[] = [];
    const { b } = broker();
    b.request(THREAD, undefined, request, (r) => replies.push(r));
    expect(replies[0]).toMatchObject({ ok: false, error: { code: "not_allowed" } });

    const down = broker(false);
    down.b.request(THREAD, RUN, request, (r) => replies.push(r));
    expect(replies[1]).toMatchObject({ ok: false, error: { code: "unavailable" } });

    b.request(THREAD, RUN, request, (r) => replies.push(r));
    expect(b.pendingCount).toBe(1);
    b.failRun(RUN, "run ended");
    expect(replies[2]).toMatchObject({ ok: false });
    expect(b.pendingCount).toBe(0);
  });
});
