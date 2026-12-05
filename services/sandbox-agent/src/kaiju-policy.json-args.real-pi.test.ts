import type { SandboxToServerFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import { runStart, startHarness, until, type Harness } from "./testing/harness.js";
import {
  FAKE_EXA_MCP_EXTENSION,
  FAUX_MODEL_EXTENSION,
  PI_AVAILABLE,
  PI_BIN,
  REAL_POLICY_EXTENSION,
  fauxScript,
} from "./testing/real-pi.js";

/**
 * KOBE-881 against the REAL pinned Pi: a model sends Exa `agent_run`'s object parameter
 * `outputSchema` as a JSON string. Pi validates arguments before any `tool_call` handler, so without
 * kaiju-policy's `message_end` coercion the call failed in Pi ("outputSchema: must be object") and
 * the server never saw it. Now the server is asked about the parsed input, and the tool runs with
 * exactly that input.
 */
type PiEventFrame = Extract<SandboxToServerFrame, { type: "pi.event" }>;
type CheckFrame = Extract<SandboxToServerFrame, { type: "policy.check" }>;

let h: Harness | undefined;
afterEach(async () => {
  expect(h?.server.violations ?? []).toEqual([]);
  await h?.close();
  h = undefined;
});

const OUTPUT_SCHEMA = {
  type: "object",
  properties: { markets: { type: "array", items: { type: "object" } } },
};

function piEvents(harness: Harness): Record<string, unknown>[] {
  return (harness.server.frames("pi.event") as PiEventFrame[]).map(
    (f) => f.event as Record<string, unknown>,
  );
}

async function toolEnd(harness: Harness, toolCallId: string) {
  const find = () =>
    piEvents(harness).find(
      (e) => e.type === "tool_execution_end" && e.toolCallId === toolCallId,
    ) as { isError: boolean; result: { content: { text: string }[] } } | undefined;
  await until(() => find() !== undefined, 30_000);
  const end = find() as NonNullable<ReturnType<typeof find>>;
  return { isError: end.isError, text: end.result.content.map((c) => c.text).join("") };
}

describe.skipIf(!PI_AVAILABLE)("kaiju-policy JSON-string arguments in real Pi (KOBE-881)", () => {
  it("decides and runs Exa agent_run with outputSchema parsed; string params stay strings", async () => {
    h = await startHarness({
      piBin: PI_BIN,
      env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
      extensions: [FAUX_MODEL_EXTENSION, FAKE_EXA_MCP_EXTENSION],
    });
    const args = {
      // A string parameter holding JSON is never parsed.
      query: '["Christmas markets in Europe"]',
      outputSchema: JSON.stringify(OUTPUT_SCHEMA),
      dataSources: '["web"]',
    };
    const result = await h.server.command(
      runStart(fauxScript([{ tool: "mcp__exa__agent_run", id: "x1", args }])),
      30_000,
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });

    const canonical = {
      query: '["Christmas markets in Europe"]',
      outputSchema: OUTPUT_SCHEMA,
      dataSources: ["web"],
    };
    const harness = h;
    await until(() => harness.server.frames("policy.check").length > 0, 30_000);
    const check = harness.server.frames("policy.check")[0] as CheckFrame;
    expect(check).toMatchObject({ tool: "mcp__exa__agent_run", tool_call_id: "x1" });
    expect(check.input).toEqual(canonical);
    // The agent keeps the coercion note to itself: the server frame has the usual fields only.
    expect(check).not.toHaveProperty("coerced_args");

    harness.server.send({
      v: 1,
      type: "policy.result",
      request_id: check.request_id,
      run_id: check.run_id,
      tool_call_id: check.tool_call_id,
      decision: "allow",
      reasons: [{ code: "user_allow_rule", stage: "user_allow", message: "allowed" }],
    } as never);
    const end = await toolEnd(harness, "x1");
    expect(end.isError, end.text).toBe(false);
    expect(JSON.parse(end.text)).toEqual(canonical);
  }, 60_000);

  it("asks the server about Pi's own coercion too, and runs exactly that input (Pi 1.6, KOBE-890)", async () => {
    h = await startHarness({
      piBin: PI_BIN,
      env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
      extensions: [FAUX_MODEL_EXTENSION, FAKE_EXA_MCP_EXTENSION],
    });
    // Pi 1.6 (pi-schema) turns a numeric string into a number and wraps a single value into an
    // array before `tool_call`; an object sent as a JSON string is still kaiju-policy's to parse.
    const args = { query: "markets", numResults: "5", dataSources: "web", outputSchema: "{}" };
    const result = await h.server.command(
      runStart(fauxScript([{ tool: "mcp__exa__agent_run", id: "x2", args }])),
      30_000,
    );
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });

    const canonical = { query: "markets", numResults: 5, dataSources: ["web"], outputSchema: {} };
    const harness = h;
    await until(() => harness.server.frames("policy.check").length > 0, 30_000);
    const check = harness.server.frames("policy.check")[0] as CheckFrame;
    expect(check.input).toEqual(canonical);

    harness.server.send({
      v: 1,
      type: "policy.result",
      request_id: check.request_id,
      run_id: check.run_id,
      tool_call_id: check.tool_call_id,
      decision: "allow",
      reasons: [{ code: "user_allow_rule", stage: "user_allow", message: "allowed" }],
    } as never);
    const end = await toolEnd(harness, "x2");
    expect(end.isError, end.text).toBe(false);
    expect(JSON.parse(end.text)).toEqual(check.input);
  }, 60_000);
});
