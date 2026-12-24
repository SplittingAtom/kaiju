import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  startLocalGateway,
  type LocalGateway,
  type SeenRequest,
} from "@kaiju/model-gateway/testing";
import type { RunMcpContext, SandboxToServerFrame } from "@kaiju/protocol/sandbox-wire";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelTokenSource } from "./models/types.js";
import {
  RUN,
  RUN_2,
  THREAD,
  THREAD_2,
  runStart,
  startHarness,
  type Harness,
} from "./testing/harness.js";
import { startFixtureMcpServer, type FixtureMcpServer } from "./testing/fixture-mcp-server.js";
import { PI_AVAILABLE, PI_BIN, REAL_POLICY_EXTENSION } from "./testing/real-pi.js";

/**
 * KOBE-1067 against the REAL pinned Pi with the real kaiju-models, kaiju-policy and the real model
 * gateway shim: a connector with 30 tools (a fixture MCP server standing in for mcp-proxy) sent
 * `deferred`. The model sees only the `tool_search` index and the connector's line in the system
 * prompt, looks a tool up, then calls it; every call (the search and each connector call) is a
 * `policy.check` the server decides, and the MCP server runs only what the server allowed. The
 * same run `direct` is the baseline for the request-size measurement (docs/ledger/KOBE-1067.md).
 */
const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_MODELS_EXTENSION =
  process.env.CI === undefined
    ? path.join(PACKAGE, "src/kaiju-models/index.ts")
    : path.join(PACKAGE, "dist/kaiju-models/index.js");
if (process.env.CI !== undefined && !existsSync(REAL_MODELS_EXTENSION)) {
  throw new Error(`kaiju-models is not built: ${REAL_MODELS_EXTENSION} (run pnpm build first)`);
}

const RUN_3 = "4f5a6b7c-8d9e-4fa0-9b2c-3d4e5f607183";
const THREAD_3 = "2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f62";
const CONNECTOR = "c0ffee00-0000-4000-8000-000000001067";
const MODEL = {
  alias: "fast",
  gateway_model: "openai/gpt-fake",
  api: "openai-completions" as const,
};
const MCP_TOKEN = "mcp-session-token-".padEnd(40, "7");

type PiEvent = Extract<SandboxToServerFrame, { type: "pi.event" }>;
type CheckFrame = Extract<SandboxToServerFrame, { type: "policy.check" }>;
type Decide = (check: CheckFrame) => "allow" | "deny";

let h: Harness | undefined;
let gateway: LocalGateway | undefined;
let mcpServer: FixtureMcpServer | undefined;
let responder: ReturnType<typeof setInterval> | undefined;
afterEach(async () => {
  if (responder !== undefined) clearInterval(responder);
  expect(h?.server.violations ?? []).toEqual([]);
  await h?.close();
  await gateway?.close();
  await mcpServer?.close();
  h = undefined;
  gateway = undefined;
  mcpServer = undefined;
  responder = undefined;
});

function fixedTokens(token: string): ModelTokenSource {
  return { current: async () => token, onChange: () => () => undefined };
}

async function start() {
  mcpServer = await startFixtureMcpServer();
  gateway = await startLocalGateway({
    enabledModels: [MODEL.gateway_model],
    isRunLeased: () => true,
  });
  h = await startHarness({
    piBin: PI_BIN,
    env: { KAIJU_POLICY_EXTENSION: REAL_POLICY_EXTENSION },
    models: {
      gatewayUrl: gateway.url,
      extension: REAL_MODELS_EXTENSION,
      tokens: fixedTokens(gateway.mintToken()),
    },
    mcp: { proxyUrl: mcpServer.url, tokens: fixedTokens(MCP_TOKEN) },
  });
  return { h, gateway, mcpServer };
}

/** Answers every policy.check as it arrives (the server's role), recording each decision. */
function answerChecks(harness: Harness, decide: Decide): Map<string, "allow" | "deny"> {
  const decided = new Map<string, "allow" | "deny">();
  responder = setInterval(() => {
    for (const check of harness.server.frames("policy.check") as CheckFrame[]) {
      if (decided.has(check.request_id)) continue;
      const decision = decide(check);
      decided.set(check.request_id, decision);
      harness.server.send({
        v: 1,
        type: "policy.result",
        request_id: check.request_id,
        run_id: check.run_id,
        tool_call_id: check.tool_call_id,
        decision,
        reasons: [
          decision === "allow"
            ? { code: "user_allow_rule", stage: "user_allow", message: "allowed" }
            : { code: "team_deny_rule", stage: "team_deny", message: "not this one" },
        ],
        ...(decision === "deny" ? { message: "not this one" } : {}),
      } as never);
    }
  }, 20);
  return decided;
}

function mcpOf(exposure: "direct" | "deferred", server: FixtureMcpServer): RunMcpContext {
  return {
    servers: [
      {
        name: "big",
        connector_id: CONNECTOR,
        tools: server.tools.map((t) => ({ name: t.name, pi_name: `mcp__big__${t.name}` })),
        ...(exposure === "deferred" ? { tool_exposure: "deferred" as const } : {}),
      },
    ],
  };
}

async function run(
  harness: Harness,
  runId: string,
  threadId: string,
  message: string,
  mcp: RunMcpContext,
): Promise<PiEvent[]> {
  const result = await harness.server.command(
    runStart(message, { run_id: runId, thread_id: threadId, config: { model: MODEL }, mcp }),
    60_000,
  );
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  await harness.server.waitFor(
    (f) => f.type === "pi.event" && f.run_id === runId && f.event.type === "agent_settled",
    90_000,
  );
  return (harness.server.frames("pi.event") as PiEvent[]).filter((f) => f.run_id === runId);
}

interface ChatBody {
  readonly tools?: { function?: { name?: string } }[];
  readonly messages?: { role: string; content: unknown }[];
}

const chatCalls = (seen: readonly SeenRequest[]) =>
  seen.filter((s) => s.path.endsWith("/chat/completions"));
const bodyOf = (s: SeenRequest): ChatBody => JSON.parse(s.body ?? "{}") as ChatBody;
const toolNames = (s: SeenRequest) =>
  (bodyOf(s).tools ?? []).map((t) => t.function?.name ?? "").sort();
const systemText = (s: SeenRequest) =>
  (bodyOf(s).messages ?? [])
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n");

/** One line per model call, for the ledger (bytes the gateway's upstream received; ~4 B/token). */
function report(label: string, calls: readonly SeenRequest[]): string {
  return calls
    .map((s, i) => {
      const tools = toolNames(s);
      const mcp = tools.filter((n) => n.startsWith("mcp__")).length;
      const bytes = s.bytes ?? 0;
      return `${label} call ${i + 1}: ${bytes} bytes (~${Math.round(bytes / 4)} tokens), ${tools.length} tools declared (${mcp} connector)`;
    })
    .join("\n");
}

describe.skipIf(!PI_AVAILABLE)("deferred connector tools in real Pi (KOBE-1067)", () => {
  it("the model sees an index, looks a tool up, and every call is decided by the server", async () => {
    const { h, gateway, mcpServer } = await start();
    const decided = answerChecks(h, (check) =>
      check.tool === "mcp__big__get_weather_forecast" &&
      (check.input as { city?: string }).city === "Oslo"
        ? "deny"
        : "allow",
    );
    const steps = [
      // Called before any search: not declared to the model.
      { name: "mcp__big__get_stock_quote", args: { id: "ACME" } },
      { name: "tool_search", args: { query: "weather forecast for a city" } },
      { name: "mcp__big__get_weather_forecast", args: { city: "Oslo" } },
      { name: "mcp__big__get_weather_forecast", args: { city: "Bergen" } },
    ];
    await run(h, RUN, THREAD, `steps: ${JSON.stringify(steps)}`, mcpOf("deferred", mcpServer));

    const calls = chatCalls(gateway.seen);
    // The first call declares tool_search and no connector tool; the system prompt names the
    // connector so the model knows to search.
    const first = calls[0] as SeenRequest;
    expect(toolNames(first)).toContain("tool_search");
    expect(toolNames(first).filter((n) => n.startsWith("mcp__"))).toEqual([]);
    expect(systemText(first)).toContain("<mcp_servers>");
    expect(systemText(first)).toContain("- mcp__big (tool_search)");
    // After the search, the found tool is declared for the next calls (and only the matches).
    const afterSearch = calls.slice(3);
    expect(afterSearch.length).toBeGreaterThan(0);
    for (const s of afterSearch) {
      expect(toolNames(s)).toContain("mcp__big__get_weather_forecast");
      expect(toolNames(s).filter((n) => n.startsWith("mcp__")).length).toBeLessThanOrEqual(8);
    }

    // Every tool call the model made was asked about: tool_search and each connector call, by
    // the name the model used; a deferred tool is never run without the server's answer.
    const checks = h.server.frames("policy.check") as CheckFrame[];
    const asked = checks.map((c) => [c.tool, c.input]);
    expect(asked).toContainEqual(["tool_search", { query: "weather forecast for a city" }]);
    expect(asked).toContainEqual(["mcp__big__get_weather_forecast", { city: "Oslo" }]);
    expect(asked).toContainEqual(["mcp__big__get_weather_forecast", { city: "Bergen" }]);
    const allowedMcp = checks
      .filter((c) => c.tool.startsWith("mcp__") && decided.get(c.request_id) === "allow")
      .map((c) => [c.tool.replace("mcp__big__", ""), c.input]);
    // The connector ran exactly what the server allowed: not the denied Oslo call.
    expect(mcpServer.calls.map((c) => [c.name, c.arguments])).toEqual(allowedMcp);
    expect(mcpServer.calls.map((c) => c.arguments)).not.toContainEqual({ city: "Oslo" });
    expect(mcpServer.calls.map((c) => c.arguments)).toContainEqual({ city: "Bergen" });
    // A deferred tool called before it was looked up is not declared: Pi refuses it as unknown,
    // so it neither runs nor needs a decision.
    expect(asked.map(([tool]) => tool)).not.toContain("mcp__big__get_stock_quote");
    const ends = (h.server.frames("pi.event") as PiEvent[]).filter(
      (f) =>
        f.event.type === "tool_execution_end" && f.event.toolName === "mcp__big__get_stock_quote",
    );
    expect(ends).toHaveLength(1);
    expect(ends[0]?.event).toMatchObject({ isError: true });
    expect(JSON.stringify(ends[0]?.event.result)).toContain("not found");
    // The session token, never anything else, authenticated the calls.
    expect(new Set(mcpServer.authorizations)).toEqual(new Set([`Bearer ${MCP_TOKEN}`]));

    console.info(report("deferred, look-up run", calls));
  }, 180_000);

  it("measures the request the gateway sees: direct versus deferred, 30 tools", async () => {
    const { h, gateway, mcpServer } = await start();
    answerChecks(h, () => "allow");
    await run(h, RUN, THREAD, "hello", mcpOf("direct", mcpServer));
    const direct = chatCalls(gateway.seen);
    await run(h, RUN_2, THREAD_2, "hello", mcpOf("deferred", mcpServer));
    const deferred = chatCalls(gateway.seen).slice(direct.length);
    expect(direct).toHaveLength(1);
    expect(deferred).toHaveLength(1);
    const d = direct[0] as SeenRequest;
    const f = deferred[0] as SeenRequest;
    expect(toolNames(d).filter((n) => n.startsWith("mcp__big__"))).toHaveLength(30);
    expect(toolNames(f).filter((n) => n.startsWith("mcp__big__"))).toEqual([]);
    expect(toolNames(f)).toContain("tool_search");
    // The deferred request is smaller by most of the 30 schemas.
    expect(f.bytes ?? 0).toBeLessThan((d.bytes ?? 0) - 5_000);

    // A run that looks one tool up and calls it, for the per-call numbers after a search.
    const steps = [
      { name: "tool_search", args: { query: "invoice by number" } },
      { name: "mcp__big__get_invoice", args: { id: "INV-7" } },
    ];
    const before = chatCalls(gateway.seen).length;
    await run(h, RUN_3, THREAD_3, `steps: ${JSON.stringify(steps)}`, mcpOf("deferred", mcpServer));
    const lookUp = chatCalls(gateway.seen).slice(before);
    expect(mcpServer.calls.map((c) => c.name)).toEqual(["get_invoice"]);

    console.info(
      [
        report("direct", direct),
        report("deferred", deferred),
        report("deferred look-up", lookUp),
      ].join("\n"),
    );
  }, 180_000);
});
