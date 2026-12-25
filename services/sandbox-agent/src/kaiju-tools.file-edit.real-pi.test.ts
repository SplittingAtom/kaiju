import { FILE_EDIT_CONTENT_MAX_BYTES } from "@kaiju/protocol";
import { SANDBOX_MAX_FRAME_BYTES, type SandboxToServerFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import type { PaceLimits } from "./wire/pacer.js";
import { RUN, startHarness, until, runStart, type Harness } from "./testing/harness.js";
import {
  FAUX_MODEL_EXTENSION,
  PI_AVAILABLE,
  PI_BIN,
  REAL_POLICY_EXTENSION,
  REAL_TOOLS_EXTENSION,
  fauxScript,
} from "./testing/real-pi.js";

/**
 * KOBE-462 against the REAL pinned Pi with the real kaiju-policy and kaiju-tools, through
 * kaiju-sandbox-agent and a fake Kaiju server: Pi lists `propose_file_edit`, kaiju-policy decides
 * first, the agent sends `file.edit_propose` with the call's input (nothing pushed or written),
 * and the server's answer is the tool result.
 */
type CheckFrame = Extract<SandboxToServerFrame, { type: "policy.check" }>;
type ProposeFrame = Extract<SandboxToServerFrame, { type: "file.edit_propose" }>;
type PiEventFrame = Extract<SandboxToServerFrame, { type: "pi.event" }>;

let h: Harness | undefined;

afterEach(async () => {
  try {
    expect(h?.server.violations ?? []).toEqual([]);
    await h?.close();
  } finally {
    h = undefined;
  }
});

/** The faux model streams a 512 KiB call as tens of thousands of deltas; the fake server has no rate limit. */
const UNPACED = { framesPerSec: 1e9, frameBurst: 1e9, bytesPerSec: 1e12, byteBurst: 1e12 };

async function start(paced: boolean | PaceLimits = true): Promise<Harness> {
  h = await startHarness({
    ...(paced === true ? {} : { pace: paced === false ? UNPACED : paced }),
    piBin: PI_BIN,
    env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
    extensions: [FAUX_MODEL_EXTENSION],
    toolsExtension: REAL_TOOLS_EXTENSION,
  });
  return h;
}

const checks = (t: Harness) => t.server.frames("policy.check") as CheckFrame[];
const proposals = (t: Harness) => t.server.frames("file.edit_propose") as ProposeFrame[];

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

describe.skipIf(!PI_AVAILABLE)("propose_file_edit in real Pi, through kaiju-sandbox-agent", () => {
  it("announces file_edits, runs kaiju-policy first, then sends file.edit_propose", async () => {
    const t = await start();
    const hello = t.server.frames("hello")[0] as { capabilities?: string[] };
    expect(hello.capabilities).toContain("file_edits");
    const args = { path: "/workspace/notes.md", content: "# Notes\n", summary: "Tidy" };
    const result = await t.server.command(
      runStart(fauxScript([{ tool: "propose_file_edit", id: "f1", args }])),
      30_000,
    );
    expect(result).toMatchObject({ ok: true });
    await until(() => checks(t).length > 0, 30_000);
    const check = checks(t)[0] as CheckFrame;
    expect(check).toMatchObject({ tool: "propose_file_edit", tool_call_id: "f1", input: args });
    // eslint-disable-next-line kaiju/no-test-sleep -- a decision is outstanding: nothing may run, and no event marks what would have run
    await new Promise((r) => setTimeout(r, 300));
    expect(proposals(t)).toEqual([]);
    t.server.send({
      v: 1,
      type: "policy.result",
      request_id: check.request_id,
      run_id: check.run_id,
      tool_call_id: check.tool_call_id,
      decision: "allow",
      reasons: [{ code: "risk_read", stage: "risk_class", message: "ok" }],
    } as never);
    await until(() => proposals(t).length > 0, 30_000);
    const frame = proposals(t)[0] as ProposeFrame;
    expect(frame).toMatchObject({ tool: "propose_file_edit", tool_call_id: "f1", input: args });
    expect(frame.run_id).toBe(RUN);
    t.server.send({
      v: 1,
      type: "file.edit_propose_result",
      request_id: frame.request_id,
      ok: true,
      op: "file_edit_propose",
      status: "awaiting_user",
      path: "notes.md",
      base_sha256: "e".repeat(64),
    } as never);
    const end = await toolEnd(t, "f1");
    expect(end.isError).toBe(false);
    expect(JSON.parse(end.text)).toMatchObject({ status: "awaiting_user", path: "notes.md" });
  }, 90_000);

  // KOBE-943 (review check 5): a 512 KiB call crosses the wire whole in file.edit_propose; on the
  // pi.event path Pi streams it as deltas (delta-only message_update), and the events that carry
  // the whole call (toolcall_end, message_end, tool_execution_start) stay under the 4 MiB pi.event
  // frame cap, so none is dropped. The server keeps the content only in file.edit_proposed (tool.call
  // and entry.committed omit inputs over 64 KiB).
  it("sends a 512 KiB proposal whole; no pi.event is dropped or over its frame cap", async () => {
    const t = await start(false);
    const content = `${"x".repeat(63)}\n`.repeat(FILE_EDIT_CONTENT_MAX_BYTES / 64);
    const args = { path: "/workspace/big.txt", content, summary: "Rewrites the file" };
    await t.server.command(
      runStart(fauxScript([{ tool: "propose_file_edit", id: "f9", args }])),
      60_000,
    );
    await until(() => checks(t).length > 0, 60_000);
    const check = checks(t)[0] as CheckFrame;
    expect(check.input).toEqual(args);
    t.server.send({
      v: 1,
      type: "policy.result",
      request_id: check.request_id,
      run_id: check.run_id,
      tool_call_id: check.tool_call_id,
      decision: "allow",
      reasons: [{ code: "risk_read", stage: "risk_class", message: "ok" }],
    } as never);
    await until(() => proposals(t).length > 0, 60_000);
    const frame = proposals(t)[0] as ProposeFrame;
    expect(frame.input).toEqual(args);
    t.server.send({
      v: 1,
      type: "file.edit_propose_result",
      request_id: frame.request_id,
      ok: true,
      op: "file_edit_propose",
      status: "awaiting_user",
      path: "big.txt",
    } as never);
    expect((await toolEnd(t, "f9")).isError).toBe(false);
    const piEvents = t.server.frames("pi.event") as PiEventFrame[];
    const types = piEvents.map((f) => (f.event as { type: string }).type);
    expect(types).not.toContain("kaiju.event_dropped");
    expect(types).toContain("tool_execution_start");
    const largest = Math.max(...piEvents.map((f) => Buffer.byteLength(JSON.stringify(f))));
    expect(largest).toBeGreaterThan(FILE_EDIT_CONTENT_MAX_BYTES);
    expect(largest).toBeLessThan(SANDBOX_MAX_FRAME_BYTES);
  }, 180_000);

  /** Allows the call's check, accepts its proposal, and returns the proposal frame. */
  async function allowAndPropose(t: Harness, path: string): Promise<ProposeFrame> {
    const check = checks(t)[0] as CheckFrame;
    t.server.send({
      v: 1,
      type: "policy.result",
      request_id: check.request_id,
      run_id: check.run_id,
      tool_call_id: check.tool_call_id,
      decision: "allow",
      reasons: [{ code: "risk_read", stage: "risk_class", message: "ok" }],
    } as never);
    await until(() => proposals(t).length > 0, 30_000);
    const frame = proposals(t)[0] as ProposeFrame;
    t.server.send({
      v: 1,
      type: "file.edit_propose_result",
      request_id: frame.request_id,
      ok: true,
      op: "file_edit_propose",
      status: "awaiting_user",
      path,
    } as never);
    return frame;
  }

  const eventsSoFar = (t: Harness) =>
    t.server.received.filter((r) => r.frame.type === "pi.event").length;

  // KOBE-953: the deltas of a fast-streamed call queue in the pacer; the policy check and the
  // tool's file.edit_propose take its control lane, so they go out long before the backlog drains
  // (before, the check waited behind every delta and Pi gave up after 60 s at 512 KiB).
  it("sends the policy check and the proposal ahead of the queued deltas when paced", async () => {
    const slow: PaceLimits = {
      framesPerSec: 200,
      frameBurst: 50,
      bytesPerSec: 3 * 1024 * 1024,
      byteBurst: SANDBOX_MAX_FRAME_BYTES,
    };
    const t = await start(slow);
    const content = `${"x".repeat(63)}\n`.repeat(512); // 32 KiB: ~2,000 deltas, ~10 s at this pace
    const args = { path: "/workspace/mid.txt", content, summary: "Paced check" };
    await t.server.command(
      runStart(fauxScript([{ tool: "propose_file_edit", id: "p1", args }])),
      30_000,
    );
    await until(() => checks(t).length > 0, 30_000);
    const atCheck = eventsSoFar(t);
    const frame = await allowAndPropose(t, "mid.txt");
    const atProposal = eventsSoFar(t);
    expect(frame.input).toEqual(args);
    expect((await toolEnd(t, "p1", 60_000)).isError).toBe(false);
    const total = eventsSoFar(t);
    expect(total).toBeGreaterThan(1000);
    expect(atCheck).toBeLessThan(total / 2);
    expect(atProposal).toBeLessThan(total / 2);
  }, 120_000);

  // ac-1 of KOBE-953 at the real pace and the full size; ~90 s, so opt-in:
  // KAIJU_TEST_PACED_512=1 pnpm --filter @kaiju/sandbox-agent exec vitest run src/kaiju-tools.file-edit.real-pi.test.ts
  it.skipIf(process.env.KAIJU_TEST_PACED_512 !== "1")(
    "lands a paced 512 KiB proposal whole (SANDBOX_SEND_PACE)",
    async () => {
      const t = await start(true);
      const content = `${"x".repeat(63)}\n`.repeat(FILE_EDIT_CONTENT_MAX_BYTES / 64);
      const args = { path: "/workspace/big.txt", content, summary: "Live 512 KiB check" };
      const started = Date.now();
      await t.server.command(
        runStart(fauxScript([{ tool: "propose_file_edit", id: "p5", args }])),
        60_000,
      );
      await until(() => checks(t).length > 0, 60_000);
      const checkAt = Date.now() - started;
      const atCheck = eventsSoFar(t);
      const frame = await allowAndPropose(t, "big.txt");
      expect(frame.input).toEqual(args);
      const proposedAt = Date.now() - started;
      expect((await toolEnd(t, "p5", 200_000)).isError).toBe(false);
      const endAt = Date.now() - started;
      const piEvents = t.server.frames("pi.event") as PiEventFrame[];
      const types = piEvents.map((f) => (f.event as { type: string }).type);
      expect(types).not.toContain("kaiju.event_dropped");
      console.log(
        `KOBE-953 paced 512 KiB: check at ${checkAt} ms after ${atCheck} events; ` +
          `proposal at ${proposedAt} ms; tool end at ${endAt} ms; ${piEvents.length} events`,
      );
      expect(checkAt).toBeLessThan(30_000);
    },
    300_000,
  );
});
