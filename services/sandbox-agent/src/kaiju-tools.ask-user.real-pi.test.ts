import type { SandboxToServerFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import { RUN, THREAD, startHarness, until, runStart, type Harness } from "./testing/harness.js";
import {
  FAUX_MODEL_EXTENSION,
  PI_AVAILABLE,
  PI_BIN,
  REAL_POLICY_EXTENSION,
  REAL_TOOLS_EXTENSION,
  fauxScript,
} from "./testing/real-pi.js";

/**
 * KOBE-1170 (AU-C) against the REAL pinned Pi with the real kaiju-policy and kaiju-tools, through
 * kaiju-sandbox-agent and a fake Kaiju server: Pi lists `ask_user` only when the agent has it on,
 * kaiju-policy decides first, the agent sends `ask.create`, the tool polls with `ask.poll`, and a
 * dropped wire does not lose the question: after the reconnect the tool polls again and the answer
 * becomes the tool result. Stop aborts a waiting call.
 */
type CheckFrame = Extract<SandboxToServerFrame, { type: "policy.check" }>;
type CreateFrame = Extract<SandboxToServerFrame, { type: "ask.create" }>;
type PollFrame = Extract<SandboxToServerFrame, { type: "ask.poll" }>;
type PiEventFrame = Extract<SandboxToServerFrame, { type: "pi.event" }>;

const QID = "0b9d7c1e-2f3a-4b5c-8d6e-7f8091a2b3c4";
const ARGS = {
  title: "Set up the report",
  questions: [
    {
      id: "region",
      prompt: "Which region?",
      kind: "single",
      options: [
        { value: "eu", label: "EU" },
        { value: "us", label: "US" },
      ],
    },
  ],
};

let h: Harness | undefined;

afterEach(async () => {
  try {
    expect(h?.server.violations ?? []).toEqual([]);
    await h?.close();
  } finally {
    h = undefined;
  }
});

async function start(askUser = true): Promise<Harness> {
  h = await startHarness({
    piBin: PI_BIN,
    env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
    extensions: [FAUX_MODEL_EXTENSION],
    toolsExtension: REAL_TOOLS_EXTENSION,
    askUser,
  });
  return h;
}

const checks = (t: Harness) => t.server.frames("policy.check") as CheckFrame[];
const creates = (t: Harness) => t.server.frames("ask.create") as CreateFrame[];
const polls = (t: Harness) =>
  t.server.received.filter((r) => r.frame.type === "ask.poll") as {
    connection: number;
    frame: PollFrame;
  }[];

async function toolEnd(t: Harness, toolCallId: string, timeoutMs = 30_000) {
  const events = () =>
    (t.server.frames("pi.event") as PiEventFrame[]).map((f) => f.event as Record<string, unknown>);
  await until(
    () => events().some((e) => e.type === "tool_execution_end" && e.toolCallId === toolCallId),
    timeoutMs,
  );
  const end = events().find(
    (e) => e.type === "tool_execution_end" && e.toolCallId === toolCallId,
  ) as { isError: boolean; result: { content: { text: string }[] } };
  return { isError: end.isError, text: end.result.content.map((c) => c.text).join("") };
}

/** Starts a run that calls ask_user, allows it and answers its create with "waiting". */
async function askAndWait(t: Harness, id: string): Promise<CreateFrame> {
  const result = await t.server.command(
    runStart(fauxScript([{ tool: "ask_user", id, args: ARGS }])),
    30_000,
  );
  expect(result).toMatchObject({ ok: true });
  await until(() => checks(t).length > 0, 30_000);
  const check = checks(t)[0] as CheckFrame;
  expect(check).toMatchObject({ tool: "ask_user", tool_call_id: id, input: ARGS });
  t.server.send({
    v: 1,
    type: "policy.result",
    request_id: check.request_id,
    run_id: check.run_id,
    tool_call_id: check.tool_call_id,
    decision: "allow",
    reasons: [{ code: "risk_read", stage: "risk_class", message: "ok" }],
  } as never);
  await until(() => creates(t).length > 0, 30_000);
  const create = creates(t)[0] as CreateFrame;
  expect(create).toMatchObject({ run_id: RUN, thread_id: THREAD, tool_call_id: id, input: ARGS });
  t.server.send({
    v: 1,
    type: "ask.create_result",
    request_id: create.request_id,
    ok: true,
    op: "ask_waiting",
    question_id: QID,
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  } as never);
  await until(() => polls(t).length > 0, 30_000);
  return create;
}

describe.skipIf(!PI_AVAILABLE)("ask_user in real Pi, through kaiju-sandbox-agent", () => {
  it("answers after a forced reconnect: the tool polls again on the new connection (ac-2)", async () => {
    const t = await start();
    const hello = t.server.frames("hello")[0] as { capabilities?: string[] };
    expect(hello.capabilities).toContain("ask_user");
    await askAndWait(t, "q1");
    const first = polls(t)[0];
    expect(first?.frame).toMatchObject({ run_id: RUN, tool_call_id: "q1", question_id: QID });
    const before = t.server.connections;
    t.server.terminate(); // the held poll is lost with the connection
    await until(() => polls(t).some((p) => p.connection > before), 30_000);
    const again = polls(t).find((p) => p.connection > before)?.frame as PollFrame;
    expect(again).toMatchObject({ tool_call_id: "q1", question_id: QID });
    t.server.send({
      v: 1,
      type: "ask.poll_result",
      request_id: again.request_id,
      ok: true,
      op: "ask_result",
      question_id: QID,
      result: { status: "answered", answers: { region: { choice: "eu" } } },
    } as never);
    const end = await toolEnd(t, "q1");
    expect(end.isError).toBe(false);
    const [json, guidance] = end.text.split("\n");
    expect(JSON.parse(json ?? "")).toEqual({
      status: "answered",
      answers: { region: { choice: "eu" } },
    });
    expect(guidance).toMatch(/use these answers/);
  }, 90_000);

  it("is aborted by Stop while it waits (ac-3)", async () => {
    const t = await start();
    await askAndWait(t, "q2");
    const stopped = await t.server.command(
      { type: "run.stop", run_id: RUN, thread_id: THREAD, mode: "abort", reason: "user_cancelled" },
      30_000,
    );
    expect(stopped).toMatchObject({ ok: true });
    const end = await toolEnd(t, "q2");
    expect(end.isError).toBe(true);
  }, 90_000);

  it("is neither announced nor offered while it is off", async () => {
    const t = await start(false);
    const hello = t.server.frames("hello")[0] as { capabilities?: string[] };
    expect(hello.capabilities ?? []).not.toContain("ask_user");
    await t.server.command(
      runStart(fauxScript([{ tool: "ask_user", id: "q3", args: ARGS }])),
      30_000,
    );
    const end = await toolEnd(t, "q3");
    expect(end.isError).toBe(true);
    expect(creates(t)).toEqual([]);
  }, 60_000);
});
