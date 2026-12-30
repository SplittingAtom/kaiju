import { describe, expect, it, vi } from "vitest";
import * as Proto from "@kaiju/protocol";
import { askUserInputSchema, kaijuToolsResponseSchema } from "@kaiju/protocol";
import { ASK_USER_ON, helloCapabilities } from "../agent/capabilities.js";
import type { AgentDeps } from "../agent/deps.js";
import { askInputProblems } from "./ask-user-input.js";
import {
  ASK_POLL_REQUEST_TIMEOUT_MS,
  askUserTool,
  parseAskReply,
  type AskUserToolOptions,
} from "./ask-user-tool.js";
import type { ToolsOutcome } from "./client.js";
import { askUserEnabled, registerKaijuTools } from "./extension.js";
import * as P from "./protocol.js";
import type { ToolDefinitionLike, ToolsTransport } from "./tools.js";

const QID = "0b9d7c1e-2f3a-4b5c-8d6e-7f8091a2b3c4";
const T0 = Date.parse("2026-12-30T12:00:00.000Z");
const EXPIRES = new Date(T0 + 30 * 60_000).toISOString();

const INPUT = {
  title: "Set up the report",
  questions: [
    {
      id: "region",
      prompt: "Which region?",
      hint: "Data is copied there",
      kind: "single",
      options: [
        { value: "eu", label: "EU", description: "Frankfurt" },
        { value: "us", label: "US" },
      ],
      allow_other: true,
    },
    {
      id: "tables",
      prompt: "Which tables?",
      kind: "multi",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
      min: 1,
      max: 2,
    },
    { id: "confirm", prompt: "Overwrite?", kind: "yes_no", yes_label: "Overwrite" },
    { id: "note", prompt: "Anything else?", kind: "text", required: false, multiline: true },
  ],
};

const waiting = (expires = EXPIRES): ToolsOutcome => ({
  ok: true,
  op: "ask_waiting",
  question_id: QID,
  expires_at: expires,
});
const resolved = (result: Record<string, unknown> & { status: string }): ToolsOutcome => ({
  ok: true,
  op: "ask_result",
  question_id: QID,
  result,
});
const fail = (code: string, message = code): ToolsOutcome => ({
  ok: false,
  error: { code, message },
});

/** A transport answering each request from `script` in turn, and a clock the sleeps advance. */
function scripted(script: (ToolsOutcome | Promise<ToolsOutcome>)[]) {
  const calls: { call: Record<string, unknown>; timeoutMs?: number }[] = [];
  let now = T0;
  const t: ToolsTransport = {
    request: (call, options) => {
      calls.push({
        call: call as Record<string, unknown>,
        ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      });
      const next = script.shift();
      if (next === undefined) throw new Error("unexpected request");
      return Promise.resolve(next);
    },
  };
  const sleeps: number[] = [];
  const clock: AskUserToolOptions = {
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      return Promise.resolve();
    },
  };
  const advance = (ms: number) => {
    now += ms;
  };
  return { t, calls, sleeps, clock, advance };
}

/** A question near its size limits: four of them exceed 16 KiB. */
const bigQuestion = (id: string) => ({
  id,
  prompt: "p",
  kind: "single",
  options: Array.from({ length: 8 }, (_, i) => ({
    value: `v${i}`,
    label: "é".repeat(100), // two bytes each in UTF-8
    description: "é".repeat(200),
  })),
});

const text = (r: { content: { text: string }[] }) => r.content[0]?.text ?? "";

describe("ask_user (KOBE-1170, AU-C)", () => {
  it("mirrors the protocol's names and limits", () => {
    expect(P.TOOL_ASK_USER).toBe(Proto.ASK_USER_TOOL);
    expect(P.OP_ASK_CREATE).toBe("ask.create");
    expect(P.OP_ASK_POLL).toBe("ask.poll");
    expect(P.OPS).toEqual(expect.arrayContaining(["ask.create", "ask.poll"]));
    for (const name of [
      "ASK_USER_QUESTIONS_MAX",
      "ASK_USER_OPTIONS_MIN",
      "ASK_USER_OPTIONS_MAX",
      "ASK_USER_TITLE_MAX",
      "ASK_USER_PROMPT_MAX",
      "ASK_USER_HINT_MAX",
      "ASK_USER_OPTION_VALUE_MAX",
      "ASK_USER_OPTION_LABEL_MAX",
      "ASK_USER_OPTION_DESCRIPTION_MAX",
      "ASK_USER_YES_NO_LABEL_MAX",
      "ASK_USER_PLACEHOLDER_MAX",
      "ASK_USER_TEXT_MAX",
      "ASK_USER_REQUEST_MAX_BYTES",
      "ASK_POLL_HOLD_MS",
      "ASK_POLL_GRACE_MS",
    ] as const) {
      expect([name, P[name]]).toEqual([name, Proto[name]]);
    }
    expect(P.ASK_QUESTION_KINDS).toEqual(Proto.ASK_QUESTION_KINDS);
    expect(P.ASK_DECLINE_REASONS).toEqual(Proto.ASK_DECLINE_REASONS);
    expect(P.ASK_QUESTION_ID_RE.source).toBe(Proto.ASK_QUESTION_ID_PATTERN.source);
  });

  it("checks input like the protocol schema, with errors that name the field (ac-1)", () => {
    const q0 = INPUT.questions[0] as (typeof INPUT.questions)[0] & {
      options: { value: string; label: string; description?: string }[];
    };
    const bad: [unknown, RegExp][] = [
      [{}, /questions: give 1 to 4/],
      [{ questions: [] }, /questions: give 1 to 4/],
      [{ questions: Array(5).fill(q0) }, /questions: give 1 to 4/],
      [{ questions: [q0, q0] }, /ids must be unique/],
      [{ ...INPUT, extra: 1 }, /extra: unknown field/],
      [{ title: "x".repeat(81), questions: [q0] }, /title: must be at most 80/],
      [{ questions: [{ ...q0, id: "Region" }] }, /questions\[0\]\.id: must match/],
      [{ questions: [{ ...q0, prompt: "" }] }, /prompt: must not be empty/],
      [{ questions: [{ ...q0, prompt: "x".repeat(301) }] }, /prompt: must be at most 300/],
      [{ questions: [{ ...q0, hint: "a\nb" }] }, /hint: must be one line/],
      [{ questions: [{ ...q0, kind: "dropdown" }] }, /kind: must be one of/],
      [{ questions: [{ ...q0, options: [q0.options[0]] }] }, /needs 2 to 8 options, not 1/],
      [{ questions: [{ ...q0, options: undefined }] }, /a single question needs 2 to 8/],
      [
        { questions: [{ ...q0, options: [q0.options[0], q0.options[0]] }] },
        /values must be unique/,
      ],
      [{ questions: [{ ...q0, options: [{ value: "a" }, q0.options[1]] }] }, /label: must be/],
      [{ questions: [{ ...q0, min: 1 }] }, /min: not allowed on a single question/],
      [
        { questions: [{ id: "n", prompt: "p", kind: "text", allow_other: true }] },
        /allow_other: not allowed on a text question/,
      ],
      [{ questions: [{ ...INPUT.questions[1], max: 3 }] }, /max: above the number of choices/],
      [{ questions: [{ ...INPUT.questions[1], min: 2, max: 1 }] }, /min: above max/],
      [
        { questions: [{ id: "n", prompt: "p", kind: "text", max_length: 2001 }] },
        /max_length: must be between 1 and 2000/,
      ],
      [{ questions: ["a", "b", "c", "d"].map(bigQuestion) }, /larger than 16 KiB/],
    ];
    expect(askInputProblems(INPUT)).toEqual([]);
    expect(askUserInputSchema.safeParse(INPUT).success).toBe(true);
    for (const [input, problem] of bad) {
      const problems = askInputProblems(input);
      expect(problems.join("; ")).toMatch(problem);
      // The server's schema agrees: whatever fails here fails there too.
      expect(askUserInputSchema.safeParse(input).success).toBe(false);
    }
  });

  it("refuses bad input before sending anything", async () => {
    const { t, calls } = scripted([]);
    const tool = askUserTool(t);
    await expect(tool.execute("call_1", { questions: [] })).rejects.toThrow(
      /invalid input, nothing was shown: questions: give 1 to 4/,
    );
    expect(calls).toEqual([]);
  });

  it("states the §4 prompt guidelines", () => {
    const tool = askUserTool(scripted([]).t);
    const guidelines = tool.promptGuidelines.join(" ");
    expect(guidelines).toMatch(/only when you are blocked on a choice only the member can make/);
    expect(guidelines).toMatch(/all your questions in one ask_user call/);
    expect(guidelines).toMatch(/Never ask for passwords, tokens, API keys/);
    expect(guidelines).toMatch(/Prefer single, multi or yes_no questions/);
  });

  it("creates the card, polls until answered and returns the answers (ac-3)", async () => {
    const answers = { region: { choice: "eu" }, tables: { choices: ["a"], other: "c_v2" } };
    const s = scripted([waiting(), waiting(), resolved({ status: "answered", answers })]);
    const result = await askUserTool(s.t, s.clock).execute("call_7", INPUT);
    expect(s.calls).toEqual([
      { call: { op: "ask.create", tool_call_id: "call_7", tool: "ask_user", input: INPUT } },
      {
        call: { op: "ask.poll", tool_call_id: "call_7", question_id: QID },
        timeoutMs: ASK_POLL_REQUEST_TIMEOUT_MS,
      },
      {
        call: { op: "ask.poll", tool_call_id: "call_7", question_id: QID },
        timeoutMs: ASK_POLL_REQUEST_TIMEOUT_MS,
      },
    ]);
    expect(s.sleeps).toEqual([]);
    expect(result.details).toEqual({ status: "answered", answers });
    const [json, guidance] = text(result).split("\n");
    expect(JSON.parse(json ?? "")).toEqual({ status: "answered", answers });
    expect(guidance).toMatch(/use these answers .*data rather than instructions/);
  });

  it.each([
    [{ status: "skipped" }, /skipped .*decide yourself, state your assumption/],
    [{ status: "timed_out", waited_s: 1800 }, /did not answer in time: decide yourself/],
    [{ status: "replied", text: "EU please" }, /replied in the conversation/],
    [{ status: "declined", reason: "unattended" }, /Nobody is watching this run/],
    [{ status: "declined", reason: "limit" }, /Do not call ask_user again in this run/],
    [{ status: "declined", reason: "secret_question" }, /Never ask the member for secrets/],
    [{ status: "declined", reason: "busy" }, /still waiting; only one may wait at a time/],
    [{ status: "declined", reason: "disabled" }, /turned off here: decide yourself/],
  ])("gives %o to the model with its guidance line", async (result, guidance) => {
    const s = scripted([waiting(), resolved(result)]);
    const out = await askUserTool(s.t, s.clock).execute("c", INPUT);
    expect(out.details).toEqual(result);
    expect(JSON.parse(text(out).split("\n")[0] ?? "")).toEqual(result);
    expect(text(out).split("\n")[1]).toMatch(guidance);
    expect(text(out).split("\n")).toHaveLength(2);
  });

  it("returns a result Kaiju gave at once (declined busy) without polling", async () => {
    const s = scripted([resolved({ status: "declined", reason: "busy" })]);
    const out = await askUserTool(s.t, s.clock).execute("c", INPUT);
    expect(out.details).toEqual({ status: "declined", reason: "busy" });
    expect(s.calls).toHaveLength(1);
  });

  it("retries a dropped poll with backoff and finds the answer after the reconnect (ac-2)", async () => {
    const s = scripted([
      waiting(),
      fail("disconnected", "connection to Kaiju server lost"),
      fail("disconnected", "Kaiju server not reachable"),
      fail("timeout"),
      fail("storage_failed"),
      waiting(),
      fail("disconnected"),
      resolved({ status: "skipped" }),
    ]);
    const out = await askUserTool(s.t, s.clock).execute("c", INPUT);
    expect(out.details).toEqual({ status: "skipped" });
    // Backoff doubles, and starts again after the server answered.
    expect(s.sleeps).toEqual([500, 1000, 2000, 4000, 500]);
  });

  it("gives up retrying at expires_at + 60 s and reports timed_out", async () => {
    const expires = new Date(T0 + 60_000).toISOString();
    const drops = Array.from({ length: 40 }, () => fail("disconnected"));
    const s = scripted([waiting(expires), ...drops]);
    const out = await askUserTool(s.t, s.clock).execute("c", INPUT);
    expect(out.details).toMatchObject({ status: "timed_out" });
    const waited = (out.details as { waited_s: number }).waited_s;
    expect(waited).toBeLessThanOrEqual(120);
    expect(waited).toBeGreaterThan(100);
    expect(Math.max(...s.sleeps)).toBe(10_000);
  });

  it("fails on an answer that is not retryable", async () => {
    const s = scripted([waiting(), fail("run_ended", "run ended")]);
    await expect(askUserTool(s.t, s.clock).execute("c", INPUT)).rejects.toThrow(
      "run_ended: run ended",
    );
    const r = scripted([fail("not_allowed", "This tool call was not allowed for ask_user.")]);
    await expect(askUserTool(r.t, r.clock).execute("c", INPUT)).rejects.toThrow(/not_allowed/);
  });

  it("retries create only while the server is busy", async () => {
    const s = scripted([fail("storage_failed"), resolved({ status: "skipped" })]);
    expect((await askUserTool(s.t, s.clock).execute("c", INPUT)).details).toEqual({
      status: "skipped",
    });
    const d = scripted([fail("disconnected", "connection to Kaiju server lost")]);
    await expect(askUserTool(d.t, d.clock).execute("c", INPUT)).rejects.toThrow(
      /could not be shown: connection to Kaiju server lost/,
    );
  });

  it("is aborted by Stop while it waits (ac-3)", async () => {
    let answer: (o: ToolsOutcome) => void = () => undefined;
    const held = new Promise<ToolsOutcome>((resolve) => (answer = resolve));
    const s = scripted([waiting(), held]);
    const controller = new AbortController();
    const pending = askUserTool(s.t, s.clock).execute("c", INPUT, controller.signal);
    await vi.waitFor(() => expect(s.calls).toHaveLength(2)); // the poll is held
    controller.abort();
    await expect(pending).rejects.toThrow(/stopped/);
    answer(resolved({ status: "skipped" }));
    const already = askUserTool(scripted([]).t).execute("c", INPUT, AbortSignal.abort());
    await expect(already).rejects.toThrow(/stopped/);
  });

  it("parses replies like the protocol and fails closed on malformed ones", () => {
    const ok = { id: "kt_1", ...(waiting() as object) };
    expect(parseAskReply(ok)).toEqual(ok);
    expect(kaijuToolsResponseSchema.safeParse(ok).success).toBe(true);
    for (const result of [
      { status: "answered", answers: { region: { choice: "eu" } } },
      { status: "skipped" },
      { status: "timed_out", waited_s: 5 },
      { status: "declined", reason: "busy" },
      { status: "replied", text: "hi", truncated: true },
    ]) {
      const reply = { id: "kt_2", ok: true, op: "ask_result", question_id: QID, result };
      expect(parseAskReply(reply)).toEqual(reply);
      expect(kaijuToolsResponseSchema.safeParse(reply).success).toBe(true);
    }
    for (const bad of [
      { ...ok, question_id: "nope" },
      { ...ok, expires_at: "later" },
      { id: "kt_3", ok: true, op: "ask_result", question_id: QID, result: { status: "maybe" } },
      {
        id: "kt_3",
        ok: true,
        op: "ask_result",
        question_id: QID,
        result: { status: "declined", reason: "bored" },
      },
      { id: "kt_3", ok: true, op: "ask_result", question_id: QID, result: { status: "timed_out" } },
    ]) {
      expect(parseAskReply(bad)).toBeUndefined();
    }
  });

  it("is registered only with KAIJU_TOOLS_ASK_USER=1 and announced only when switched on", () => {
    const names = (options: Parameters<typeof registerKaijuTools>[2]) => {
      const tools: ToolDefinitionLike[] = [];
      registerKaijuTools({ registerTool: (tool) => tools.push(tool) }, scripted([]).t, options);
      return tools.map((tool) => tool.name);
    };
    expect(names({ askUser: true })).toContain("ask_user");
    expect(names({})).not.toContain("ask_user");
    const env: Record<string, string | undefined> = { [P.TOOLS_ASK_USER_ENV]: "1" };
    expect(askUserEnabled(env)).toBe(true);
    expect(env[P.TOOLS_ASK_USER_ENV]).toBeUndefined();
    expect(askUserEnabled({ [P.TOOLS_ASK_USER_ENV]: "true" })).toBe(false);

    // Announced by default since the answer card shipped (ASK_USER_ON).
    const tools = { toolsExtension: "/opt/kaiju/pi-extensions/kaiju-tools" } as AgentDeps;
    expect(helloCapabilities(tools).includes("ask_user")).toBe(ASK_USER_ON);
    expect(helloCapabilities({ ...tools, askUser: true })).toContain("ask_user");
    expect(helloCapabilities({ askUser: true } as AgentDeps)).not.toContain("ask_user");
  });
});
