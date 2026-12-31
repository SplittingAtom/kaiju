import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalGateway, type LocalGateway } from "@kaiju/model-gateway/testing";
import type { RunMcpContext, SandboxToServerFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelTokenSource } from "./models/types.js";
import { startFixtureMcpServer, type FixtureMcpServer } from "./testing/fixture-mcp-server.js";
import { RUN, THREAD, runStart, startHarness, until, type Harness } from "./testing/harness.js";
import {
  FAUX_MODEL_EXTENSION,
  PI_AVAILABLE,
  PI_BIN,
  REAL_CODEMODE_EXTENSION,
  REAL_POLICY_EXTENSION,
  REAL_TOOLS_EXTENSION,
  fauxScript,
} from "./testing/real-pi.js";

/**
 * KOBE-1076 against the REAL pinned Pi with the real kaiju-codemode, kaiju-policy and kaiju-tools,
 * through kaiju-sandbox-agent and a fake Kaiju server: scripts exist only for a run whose config
 * turns codemode on, every nested call waits for its own decision, and an approval, a denial, a
 * script that ends first, Stop and a lost connection in the middle of a script each leave nothing
 * running that the server did not allow.
 */
type CheckFrame = Extract<SandboxToServerFrame, { type: "policy.check" }>;
type PiEventFrame = Extract<SandboxToServerFrame, { type: "pi.event" }>;
type PiEvent = Record<string, unknown>;

const MODELS_EXTENSION = path.join(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  process.env.CI === undefined ? "src/kaiju-models/index.ts" : "dist/kaiju-models/index.js",
);
const MODEL = {
  alias: "fast",
  gateway_model: "openai/gpt-fake",
  api: "openai-completions" as const,
};

let h: Harness | undefined;
let gateway: LocalGateway | undefined;
let mcpServer: FixtureMcpServer | undefined;
afterEach(async () => {
  try {
    expect(h?.server.violations ?? []).toEqual([]);
  } finally {
    await h?.close();
    await gateway?.close();
    await mcpServer?.close();
    h = undefined;
    gateway = undefined;
    mcpServer = undefined;
  }
});

async function start(): Promise<Harness> {
  h = await startHarness({
    piBin: PI_BIN,
    env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
    extensions: [FAUX_MODEL_EXTENSION],
    toolsExtension: REAL_TOOLS_EXTENSION,
    codemodeExtension: REAL_CODEMODE_EXTENSION,
    askUser: true,
  });
  return h;
}

const checks = (t: Harness) => t.server.frames("policy.check") as CheckFrame[];
const events = (t: Harness): PiEvent[] =>
  (t.server.frames("pi.event") as PiEventFrame[]).map((f) => f.event as PiEvent);
const settled = (t: Harness) =>
  until(() => events(t).some((e) => e.type === "agent_settled"), 30_000);

async function checkOf(t: Harness, tool: string, nth = 0): Promise<CheckFrame> {
  const of = () => checks(t).filter((c) => c.tool === tool);
  await until(() => of().length > nth, 30_000);
  return of()[nth] as CheckFrame;
}

function answer(t: Harness, check: CheckFrame, decision: "allow" | "deny", message = "no"): void {
  t.server.send({
    v: 1,
    type: "policy.result",
    request_id: check.request_id,
    run_id: check.run_id,
    tool_call_id: check.tool_call_id,
    decision,
    reasons: [{ code: "risk_read", stage: "risk_class", message: "x" }],
    ...(decision === "deny" ? { message } : {}),
  } as never);
}

const pending = (t: Harness, check: CheckFrame) =>
  t.server.send({
    v: 1,
    type: "policy.pending",
    request_id: check.request_id,
    run_id: check.run_id,
    tool_call_id: check.tool_call_id,
    approval_id: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
    expires_at: new Date(Date.now() + 3_600_000).toISOString(),
  } as never);

/** Starts a run whose model plays one script, and allows the script itself. */
async function script(t: Harness, code: string, config: object = { codemode: true }) {
  const started = await t.server.command(
    runStart(fauxScript([{ tool: "codemode", id: "cm1", args: { code } }]), { config }),
    30_000,
  );
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
}
async function allowedScript(t: Harness, code: string) {
  await script(t, code);
  const parent = await checkOf(t, "codemode");
  expect(parent).toMatchObject({ tool_call_id: "cm1", input: { code } });
  expect(parent).not.toHaveProperty("parent_tool_call_id");
  answer(t, parent, "allow");
}

function endOf(t: Harness, id: string) {
  const e = events(t).find((x) => x.type === "tool_execution_end" && x.toolCallId === id) as
    { isError: boolean; result: { content: { text?: string }[] } } | undefined;
  return e && { isError: e.isError, text: e.result.content.map((c) => c.text ?? "").join("") };
}
async function ended(t: Harness, id: string) {
  await until(() => endOf(t, id) !== undefined, 30_000);
  return endOf(t, id) as { isError: boolean; text: string };
}

describe.skipIf(!PI_AVAILABLE)("codemode in real Pi (KOBE-1076)", () => {
  it("is announced, and absent from a run whose config does not turn it on", async () => {
    const t = await start();
    const hello = t.server.frames("hello")[0] as { capabilities?: string[] };
    expect(hello.capabilities).toContain("codemode");
    await script(t, "return 1", {});
    expect(await ended(t, "cm1")).toMatchObject({
      isError: true,
      text: expect.stringContaining("not found"),
    });
    expect(checks(t)).toEqual([]);
    await settled(t);
  }, 60_000);

  it("asks about each nested call under its parent; the script waits for an approval while parallel calls go on", async () => {
    const t = await start();
    await allowedScript(
      t,
      `const [a, b] = await Promise.all([
         tools.bash({ command: "echo one > one.txt; echo one" }),
         tools.write({ path: "two.txt", content: "two" }),
       ]);
       return "both done";`,
    );
    const bash = await checkOf(t, "bash");
    const write = await checkOf(t, "write");
    for (const c of [bash, write]) {
      expect(c).toMatchObject({ run_id: RUN, thread_id: THREAD, parent_tool_call_id: "cm1" });
      expect(c.tool_call_id).toMatch(/^cm1\/\d+$/);
    }
    pending(t, write);
    answer(t, bash, "allow");
    expect(await ended(t, bash.tool_call_id)).toMatchObject({ isError: false });
    expect(existsSync(path.join(t.workspace, "one.txt"))).toBe(true);
    // The approval is still open: neither the write nor the script's end happened.
    expect(existsSync(path.join(t.workspace, "two.txt"))).toBe(false);
    expect(endOf(t, "cm1")).toBeUndefined();
    answer(t, write, "allow");
    expect(await ended(t, "cm1")).toMatchObject({
      isError: false,
      text: expect.stringContaining("both done"),
    });
    expect(existsSync(path.join(t.workspace, "two.txt"))).toBe(true);
    // The events name the parent, so the transcript can show the calls under the script.
    const starts = events(t).filter((e) => e.type === "tool_execution_start");
    expect(starts.filter((e) => e.parentToolCallId === "cm1")).toHaveLength(2);
    await settled(t);
  }, 60_000);

  it("records a store above every later script on the branch, and a load() as no call", async () => {
    // The server hides scripts' results from readers of a shared thread by these entries
    // (services/server/src/threads/admin-redaction.ts): Pi must go on writing them like this.
    const t = await start();
    const step = (id: string, code: string) => ({ tool: "codemode", id, args: { code } });
    const started = await t.server.command(
      runStart(
        fauxScript([
          step("cm1", `store("rows", "kept value"); return "stored"`),
          step("cm2", `const again = load; return again("rows")`),
        ]),
        { config: { codemode: true } },
      ),
      30_000,
    );
    expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
    answer(t, await checkOf(t, "codemode"), "allow");
    answer(t, await checkOf(t, "codemode", 1), "allow");
    expect((await ended(t, "cm2")).text).toContain("kept value");
    await settled(t);
    const read = await t.server.command(
      { type: "pi.command", thread_id: THREAD, command: { id: "srv", type: "get_entries" } },
      30_000,
    );
    type Entry = {
      id: string;
      parentId: string | null;
      type: string;
      customType?: string;
      message?: { toolCallId?: string; toolName?: string; nestedCalls?: unknown };
    };
    const entries = (read as unknown as { data: { entries: Entry[] } }).data.entries;
    const byId = new Map(entries.map((e) => [e.id, e]));
    const loaded = entries.find((e) => e.message?.toolCallId === "cm2");
    expect(loaded?.message).toMatchObject({ toolName: "codemode" });
    expect(loaded?.message?.nestedCalls).toBeUndefined();
    const above: Entry[] = [];
    for (let e = loaded; e?.parentId;) {
      e = byId.get(e.parentId);
      if (e) above.push(e);
    }
    expect(above).toContainEqual(
      expect.objectContaining({ type: "custom", customType: "codemode-store" }),
    );
  }, 60_000);

  it("a denial rejects that call inside the script only, and nothing of it runs", async () => {
    const t = await start();
    await allowedScript(
      t,
      `let why = "none";
       try { await tools.write({ path: "denied.txt", content: "x" }); } catch (e) { why = e.message; }
       const after = await tools.bash({ command: "echo after" });
       return why + " | " + after.output;`,
    );
    answer(t, await checkOf(t, "write"), "deny", "You denied this tool call.");
    answer(t, await checkOf(t, "bash"), "allow");
    const end = await ended(t, "cm1");
    expect(end.isError).toBe(false);
    expect(end.text).toContain("policy.denied: You denied this tool call.");
    expect(end.text).toContain("after");
    expect(existsSync(path.join(t.workspace, "denied.txt"))).toBe(false);
    await settled(t);
  }, 60_000);

  it("a script that times out during an approval never runs the call, and only the script reports its end", async () => {
    const t = await start();
    await allowedScript(
      t,
      `// @options: {"timeout_ms": 1500}
       await tools.write({ path: "late.txt", content: "x" });`,
    );
    const write = await checkOf(t, "write");
    pending(t, write);
    expect(await ended(t, "cm1")).toMatchObject({ isError: true });
    // Pi sends no end for the waiting call: the server settles it on the parent's end (settling
    // is tested in services/server nested-checks.test.ts and approvals.lifecycle.db.test.ts).
    answer(t, write, "allow");
    await settled(t);
    expect(endOf(t, write.tool_call_id)).toBeUndefined();
    expect(existsSync(path.join(t.workspace, "late.txt"))).toBe(false);
  }, 60_000);

  it("Stop in the middle of a script ends it and the call waiting for approval", async () => {
    const t = await start();
    await allowedScript(t, `await tools.write({ path: "stopped.txt", content: "x" }); return 1`);
    const write = await checkOf(t, "write");
    pending(t, write);
    const stopped = await t.server.command(
      {
        type: "run.stop",
        run_id: RUN,
        thread_id: THREAD,
        mode: "abort",
        reason: "user_cancelled",
      },
      30_000,
    );
    expect(stopped).toMatchObject({ ok: true });
    await settled(t);
    answer(t, write, "allow");
    expect(existsSync(path.join(t.workspace, "stopped.txt"))).toBe(false);
  }, 60_000);

  it("a lost connection denies the waiting nested call; the script sees it and the run goes on", async () => {
    const t = await start();
    await allowedScript(
      t,
      `try { await tools.write({ path: "lost.txt", content: "x" }); return "ran"; }
       catch (e) { return "caught " + e.message; }`,
    );
    const write = await checkOf(t, "write");
    pending(t, write);
    t.server.terminate();
    const end = await ended(t, "cm1");
    expect(end.text).toContain("caught policy.denied:");
    answer(t, write, "allow"); // the old request: nothing waits for it any more
    await settled(t);
    expect(existsSync(path.join(t.workspace, "lost.txt"))).toBe(false);
  }, 60_000);

  it("offers scripts no model helpers, no Node and no nested script", async () => {
    const t = await start();
    await allowedScript(
      t,
      `return JSON.stringify([typeof models, typeof process, typeof require, typeof fetch,
         ALL_TOOLS.some((x) => x.name === "codemode")]);`,
    );
    const end = await ended(t, "cm1");
    expect(end.text).toContain(
      JSON.stringify(["undefined", "undefined", "undefined", "undefined", false]),
    );
    expect(checks(t)).toHaveLength(1);
    await settled(t);
  }, 60_000);

  it("codemode hidden by the agent's tool list is not callable even when Pi loaded it", async () => {
    const t = await start();
    await script(t, "return 1", { codemode: true, hidden_tools: ["codemode"] });
    // The scripted model activates it on its own; kaiju-policy removes it again after.
    const end = await ended(t, "cm1");
    expect(end.isError).toBe(true);
    await settled(t);
  }, 60_000);

  it("ask_user works inside a script and is its own decided call", async () => {
    const t = await start();
    const questions = [
      {
        id: "region",
        prompt: "Which region?",
        kind: "single",
        options: [
          { value: "eu", label: "EU" },
          { value: "us", label: "US" },
        ],
      },
    ];
    await allowedScript(
      t,
      `return "got " + JSON.stringify(await tools.ask_user(${JSON.stringify({ title: "Set up", questions })}));`,
    );
    const ask = await checkOf(t, "ask_user");
    expect(ask).toMatchObject({ parent_tool_call_id: "cm1" });
    answer(t, ask, "allow");
    await until(() => t.server.frames("ask.create").length > 0, 30_000);
    const create = t.server.frames("ask.create")[0] as { request_id: string; tool_call_id: string };
    expect(create.tool_call_id).toBe(ask.tool_call_id);
    t.server.send({
      v: 1,
      type: "ask.create_result",
      request_id: create.request_id,
      ok: true,
      op: "ask_result",
      question_id: "0b9d7c1e-2f3a-4b5c-8d6e-7f8091a2b3c4",
      result: { status: "answered", answers: { region: { choice: "eu" } } },
    } as never);
    const end = await ended(t, "cm1");
    expect(end).toMatchObject({ isError: false, text: expect.stringContaining("got ") });
    expect(end.text).toContain("eu");
    await settled(t);
  }, 60_000);
});

const fixedTokens = (token: string): ModelTokenSource => ({
  current: async () => token,
  onChange: () => () => undefined,
});

describe.skipIf(!PI_AVAILABLE)("codemode with deferred connector tools in real Pi", () => {
  it("is declared next to tool_search only when on; a script's connector calls are each decided", async () => {
    mcpServer = await startFixtureMcpServer();
    gateway = await startLocalGateway({
      enabledModels: [MODEL.gateway_model],
      isRunLeased: () => true,
    });
    const t = (h = await startHarness({
      piBin: PI_BIN,
      env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
      models: {
        gatewayUrl: gateway.url,
        extension: MODELS_EXTENSION,
        tokens: fixedTokens(gateway.mintToken()),
      },
      mcp: {
        proxyUrl: mcpServer.url,
        tokens: fixedTokens("mcp-session-token-".padEnd(40, "7")),
      },
      codemodeExtension: REAL_CODEMODE_EXTENSION,
    }));
    const mcp: RunMcpContext = {
      servers: [
        {
          name: "big",
          connector_id: "c0ffee00-0000-4000-8000-000000001076",
          tools: mcpServer.tools.map((x) => ({ name: x.name, pi_name: `mcp__big__${x.name}` })),
          tool_exposure: "deferred",
        },
      ],
    };
    const answered = new Set<string>();
    const responder = setInterval(() => {
      for (const c of checks(t)) {
        if (answered.has(c.request_id)) continue;
        answered.add(c.request_id);
        answer(t, c, (c.input as { city?: string }).city === "Oslo" ? "deny" : "allow");
      }
    }, 20);
    try {
      const code = `const r = await Promise.allSettled(["Oslo", "Bergen", "Tromso"].map(
          (city) => tools.mcp__big__get_weather_forecast({ city })));
        return r.map((x) => x.status).join(",");`;
      const go = async (runId: string, thread: string, config: object, message: string) => {
        const res = await t.server.command(
          runStart(message, {
            run_id: runId,
            thread_id: thread,
            config: { model: MODEL, ...config },
            mcp,
          }),
          60_000,
        );
        expect(res, JSON.stringify(res)).toMatchObject({ ok: true });
        await t.server.waitFor(
          (f) => f.type === "pi.event" && f.run_id === runId && f.event.type === "agent_settled",
          90_000,
        );
      };
      const steps = `steps: ${JSON.stringify([{ name: "codemode", args: { code } }])}`;
      await go(RUN, THREAD, { codemode: true }, steps);
      type Body = { tools?: { function?: { name?: string; description?: string } }[] };
      const chats = () =>
        (gateway as LocalGateway).seen
          .filter((s) => s.path.endsWith("/chat/completions"))
          .map((s) => JSON.parse(s.body ?? "{}") as Body);
      const declared = chats()[0]?.tools ?? [];
      const tool = declared.find((x) => x.function?.name === "codemode");
      expect(declared.map((x) => x.function?.name)).toEqual(
        expect.arrayContaining(["codemode", "tool_search", "bash"]),
      );
      expect(tool?.function?.description).not.toMatch(/generateImages|classify/);
      const nested = checks(t).filter((c) => c.tool === "mcp__big__get_weather_forecast");
      expect(nested.map((c) => c.input)).toHaveLength(3);
      expect(nested.every((c) => c.parent_tool_call_id !== undefined)).toBe(true);
      // The connector ran what the server allowed, not the denied call.
      expect(mcpServer.calls.map((c) => c.arguments.city).sort()).toEqual(["Bergen", "Tromso"]);
      const parentEnd = events(t).find(
        (e) => e.type === "tool_execution_end" && e.toolName === "codemode",
      );
      expect(JSON.stringify(parentEnd)).toContain("rejected,fulfilled,fulfilled");

      const before = chats().length;
      await go(
        "3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6072",
        "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f61",
        {},
        "hello",
      );
      const off = (chats()[before]?.tools ?? []).map((x) => x.function?.name);
      expect(off).toContain("tool_search");
      expect(off).not.toContain("codemode");
    } finally {
      clearInterval(responder);
    }
  }, 180_000);
});
