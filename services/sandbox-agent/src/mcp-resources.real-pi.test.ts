import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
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
import {
  startFixtureMcpServer,
  type FixtureMcpServer,
  type FixtureResources,
  type FixtureTool,
} from "./testing/fixture-mcp-server.js";
import {
  EXECUTOR_BUILT,
  EXECUTOR_ENTRY,
  PI_AVAILABLE,
  PI_BIN,
  REAL_EXEC_EXTENSION,
  REAL_POLICY_EXTENSION,
} from "./testing/real-pi.js";

/**
 * KOBE-1121 (RS-3) against the REAL pinned Pi with the real kaiju-models, kaiju-policy and the real
 * model gateway shim, as KOBE-1046 ac-3 and KOBE-1067: a connector sent with `resources: true` is
 * written visible to Pi, so Pi offers its resource tools, while the connector's own tools keep the
 * exposure the run chose (direct or deferred) and its unlisted tools stay unreachable. Every list
 * and read is a `policy.check` (the server's decision, here answered by the test in its place);
 * the fixture MCP server (standing in for mcp-proxy) serves only what was allowed. Text over 20 KB
 * is cut in the middle with the full text in a temp file, an image comes back as an image, a
 * binary as a temp file path, and a denied read (or a `ui://` one) reaches the model as the
 * refusal.
 */
const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REAL_MODELS_EXTENSION =
  process.env.CI === undefined
    ? path.join(PACKAGE, "src/kaiju-models/index.ts")
    : path.join(PACKAGE, "dist/kaiju-models/index.js");
if (process.env.CI !== undefined && !existsSync(REAL_MODELS_EXTENSION)) {
  throw new Error(`kaiju-models is not built: ${REAL_MODELS_EXTENSION} (run pnpm build first)`);
}

const CONNECTOR = "c0ffee00-0000-4000-8000-000000001121";
const MODEL = {
  alias: "fast",
  gateway_model: "openai/gpt-fake",
  api: "openai-completions" as const,
};
const MCP_TOKEN = "mcp-session-token-".padEnd(40, "8");

type PiEvent = Extract<SandboxToServerFrame, { type: "pi.event" }>;
type CheckFrame = Extract<SandboxToServerFrame, { type: "policy.check" }>;

const TEXT_URI = "docs://handbook/long.md";
const IMAGE_URI = "docs://images/logo.png";
const BINARY_URI = "docs://exports/report.zip";
const SECRET_URI = "docs://hr/salaries.csv";
const APP_URI = "ui://docs/viewer";
/** 30 KB of numbered lines: over Pi's 20 KB model limit. */
const LONG_TEXT = Array.from({ length: 600 }, (_, i) =>
  `line ${String(i).padStart(4, "0")} `.padEnd(50, "x"),
).join("\n");
/** A 1x1 PNG. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const BINARY = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0x10, 0x80, 0x01, 0x02]);

const RESOURCES: FixtureResources = {
  resources: [
    { uri: TEXT_URI, name: "Handbook", mimeType: "text/markdown" },
    { uri: IMAGE_URI, name: "Logo", mimeType: "image/png" },
    { uri: BINARY_URI, name: "Report", mimeType: "application/zip" },
    { uri: APP_URI, name: "Viewer", mimeType: "text/html;profile=mcp-app" },
  ],
  templates: [{ uriTemplate: "docs://handbook/{page}", name: "Handbook page" }],
  contents: {
    [TEXT_URI]: [{ uri: TEXT_URI, mimeType: "text/markdown", text: LONG_TEXT }],
    [IMAGE_URI]: [{ uri: IMAGE_URI, mimeType: "image/png", blob: PNG }],
    [BINARY_URI]: [
      { uri: BINARY_URI, mimeType: "application/zip", blob: BINARY.toString("base64") },
    ],
    [SECRET_URI]: [{ uri: SECRET_URI, mimeType: "text/csv", text: "name,salary\n" }],
    [APP_URI]: [{ uri: APP_URI, mimeType: "text/html;profile=mcp-app", text: "<html></html>" }],
  },
};
const TOOLS: FixtureTool[] = [
  {
    name: "search",
    description: "Search the docs.",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  },
  {
    name: "delete_all",
    description: "Delete every document.",
    inputSchema: { type: "object", properties: {} },
  },
];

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

async function start(options: { exec?: boolean; resources?: FixtureResources } = {}) {
  mcpServer = await startFixtureMcpServer(TOOLS, options.resources ?? RESOURCES);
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
    ...(options.exec === true
      ? {
          exec: {
            extension: REAL_EXEC_EXTENSION,
            wiring: { executorEntry: EXECUTOR_ENTRY, nodeBin: process.execPath },
          },
        }
      : {}),
  });
  return { h, gateway, mcpServer };
}

const DENIAL = "Reading salaries needs HR's approval.";
const APP_DENIAL = "ui:// resources are app views: they are not read as resources.";

/**
 * The server's part: allow, except the salaries file (a team deny rule) and `ui://` (refused by
 * the server's CR-5 check, connector-resources §4.3), answered with the server's message.
 */
function answerChecks(harness: Harness): Map<string, "allow" | "deny"> {
  const decided = new Map<string, "allow" | "deny">();
  responder = setInterval(() => {
    for (const check of harness.server.frames("policy.check") as CheckFrame[]) {
      if (decided.has(check.request_id)) continue;
      const uri = String((check.input as { uri?: unknown }).uri ?? "");
      const message =
        uri === SECRET_URI ? DENIAL : uri.startsWith("ui://") ? APP_DENIAL : undefined;
      const decision = message === undefined ? "allow" : "deny";
      decided.set(check.request_id, decision);
      harness.server.send({
        v: 1,
        type: "policy.result",
        request_id: check.request_id,
        run_id: check.run_id,
        tool_call_id: check.tool_call_id,
        decision,
        reasons: [
          message === undefined
            ? { code: "user_allow_rule", stage: "user_allow", message: "allowed" }
            : { code: "team_deny_rule", stage: "team_deny", message },
        ],
        ...(message === undefined ? {} : { message }),
      } as never);
    }
  }, 20);
  return decided;
}

function mcpOf(options: { deferred?: boolean; templates?: boolean } = {}): RunMcpContext {
  return {
    servers: [
      {
        name: "docs",
        connector_id: CONNECTOR,
        // `delete_all` is not offered to this run: it must stay unreachable.
        tools: [{ name: "search", pi_name: "mcp__docs__search" }],
        resources: true,
        ...(options.deferred === true ? { tool_exposure: "deferred" as const } : {}),
        ...(options.templates === true ? { resource_templates: true as const } : {}),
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
  hiddenTools?: string[],
  acceptsImages?: boolean,
) {
  const config = {
    model: MODEL,
    ...(acceptsImages === undefined ? {} : { model_accepts_images: acceptsImages }),
    ...(hiddenTools === undefined ? {} : { hidden_tools: hiddenTools }),
  };
  const result = await harness.server.command(
    runStart(message, { run_id: runId, thread_id: threadId, config, mcp }),
    60_000,
  );
  expect(result, JSON.stringify([result, harness.server.frames("pi.exited")])).toMatchObject({
    ok: true,
  });
  await harness.server.waitFor(
    (f) => f.type === "pi.event" && f.run_id === runId && f.event.type === "agent_settled",
    90_000,
  );
}

interface ChatBody {
  readonly tools?: { function?: { name?: string } }[];
}
const chatCalls = (seen: readonly SeenRequest[]) =>
  seen.filter((s) => s.path.endsWith("/chat/completions"));
const toolNames = (s: SeenRequest) =>
  ((JSON.parse(s.body ?? "{}") as ChatBody).tools ?? []).map((t) => t.function?.name ?? "").sort();

interface ToolEnd {
  readonly toolName: string;
  readonly isError?: boolean;
  readonly result?: {
    content?: { type: string; text?: string; data?: string; mimeType?: string }[];
  };
}
function endsOf(harness: Harness, runId: string): ToolEnd[] {
  return (harness.server.frames("pi.event") as PiEvent[])
    .filter((f) => f.run_id === runId && f.event.type === "tool_execution_end")
    .map((f) => f.event as unknown as ToolEnd);
}
const textOf = (end: ToolEnd | undefined) =>
  (end?.result?.content ?? []).flatMap((c) => (c.type === "text" ? [c.text ?? ""] : [])).join("\n");

describe.skipIf(!PI_AVAILABLE)("connector resources in real Pi (KOBE-1121)", () => {
  it("lists and reads behind the server's decision: long text, image, binary, denials", async () => {
    const { h, gateway, mcpServer } = await start();
    const decided = answerChecks(h);
    const steps = [
      { name: "list_mcp_resources", args: { server: "docs" } },
      { name: "read_mcp_resource", args: { server: "docs", uri: TEXT_URI } },
      { name: "read_mcp_resource", args: { server: "docs", uri: IMAGE_URI } },
      { name: "read_mcp_resource", args: { server: "docs", uri: BINARY_URI } },
      { name: "read_mcp_resource", args: { server: "docs", uri: SECRET_URI } },
      { name: "read_mcp_resource", args: { server: "docs", uri: APP_URI } },
      { name: "mcp__docs__delete_all", args: {} },
    ];
    await run(h, RUN, THREAD, `steps: ${JSON.stringify(steps)}`, mcpOf());

    // Declared: the resource tools and the run's one direct tool. Not the template listing (no
    // approved templates: KAIJU_HIDDEN_TOOLS) and not the tool the run was not offered.
    const calls = chatCalls(gateway.seen);
    const first = calls[0] as SeenRequest;
    expect(toolNames(first)).toEqual(
      expect.arrayContaining(["list_mcp_resources", "read_mcp_resource", "mcp__docs__search"]),
    );
    expect(toolNames(first)).not.toContain("list_mcp_resource_templates");
    expect(toolNames(first)).not.toContain("mcp__docs__delete_all");
    for (const s of calls) expect(toolNames(s)).not.toContain("list_mcp_resource_templates");

    // Every resource call was a policy.check by Pi's tool name, with its tool call id and input.
    const checks = (h.server.frames("policy.check") as CheckFrame[]).filter(
      (c) => c.run_id === RUN,
    );
    expect(checks.map((c) => [c.tool, c.input])).toEqual(
      steps.slice(0, 6).map((s) => [s.name, s.args]),
    );
    for (const c of checks) expect(c.tool_call_id).toMatch(/^call_fake_/);

    // The fixture served exactly what was allowed: never the denied or the ui:// read.
    expect(mcpServer.resourceRequests.map((r) => [r.method, r.params.uri])).toEqual([
      ["resources/list", undefined],
      ["resources/read", TEXT_URI],
      ["resources/read", IMAGE_URI],
      ["resources/read", BINARY_URI],
    ]);
    expect(mcpServer.calls).toEqual([]);
    const allowed = checks.filter((c) => decided.get(c.request_id) === "allow").length;
    expect(allowed).toBe(4);

    const ends = endsOf(h, RUN);
    const [list, text, image, binary, denied, app, unlisted] = ends;
    // Listing: JSON, the ui:// app view left out by Pi.
    expect(list?.isError).not.toBe(true);
    const listed = JSON.parse(textOf(list)) as { resources: { uri: string; server: string }[] };
    expect(listed.resources.map((r) => r.uri)).toEqual([TEXT_URI, IMAGE_URI, BINARY_URI]);
    expect(listed.resources.every((r) => r.server === "docs")).toBe(true);
    // Long text: middle cut for the model, the full text in a temp file.
    const cut = textOf(text);
    expect(cut).toContain("Warning: truncated output");
    expect(cut).toContain("chars truncated");
    expect(cut.length).toBeLessThan(LONG_TEXT.length);
    const full = /\[Full output: (\S+) \(read it with offset\/limit\)\]/.exec(cut)?.[1];
    expect(full).toBeDefined();
    expect(await readFile(full as string, "utf8")).toBe(LONG_TEXT);
    // Image: an image block.
    expect(image?.result?.content).toContainEqual(
      expect.objectContaining({ type: "image", mimeType: "image/png", data: PNG }),
    );
    // Binary: saved to a temp file whose path the model gets.
    const saved = /saved to (\S+)\]/.exec(textOf(binary))?.[1];
    expect(textOf(binary)).toContain(
      `[Binary resource ${BINARY_URI} (application/zip, 10B) saved to`,
    );
    expect(Buffer.compare(await readFile(saved as string), BINARY)).toBe(0);
    // Denied and ui:// reads: refused with the server's message, which the model sees.
    expect(denied?.isError).toBe(true);
    expect(textOf(denied)).toContain(DENIAL);
    expect(app?.isError).toBe(true);
    expect(textOf(app)).toContain(APP_DENIAL);
    const lastBody = (calls.at(-1) as SeenRequest).body ?? "";
    expect(lastBody).toContain(DENIAL);
    expect(lastBody).toContain(APP_DENIAL);
    // The tool the run was not offered is unknown to Pi: no check, never run.
    expect(unlisted?.isError).toBe(true);
    expect(textOf(unlisted)).toContain("not found");
    expect(new Set(mcpServer.authorizations)).toEqual(new Set([`Bearer ${MCP_TOKEN}`]));
  }, 180_000);

  it("deferred tools stay deferred while the resource tools are declared; templates when approved", async () => {
    const { h, gateway, mcpServer } = await start();
    answerChecks(h);
    const steps = [
      { name: "list_mcp_resource_templates", args: { server: "docs" } },
      { name: "read_mcp_resource", args: { server: "docs", uri: SECRET_URI } },
    ];
    await run(
      h,
      RUN_2,
      THREAD_2,
      `steps: ${JSON.stringify(steps)}`,
      mcpOf({ deferred: true, templates: true }),
    );
    const first = chatCalls(gateway.seen)[0] as SeenRequest;
    expect(toolNames(first)).toEqual(
      expect.arrayContaining([
        "list_mcp_resources",
        "list_mcp_resource_templates",
        "read_mcp_resource",
        "tool_search",
      ]),
    );
    expect(toolNames(first).filter((n) => n.startsWith("mcp__"))).toEqual([]);
    const checks = (h.server.frames("policy.check") as CheckFrame[]).map((c) => [c.tool, c.input]);
    expect(checks).toEqual(steps.map((s) => [s.name, s.args]));
    const [templates, denied] = endsOf(h, RUN_2);
    const listed = JSON.parse(textOf(templates)) as {
      resourceTemplates: { uriTemplate: string }[];
    };
    expect(listed.resourceTemplates.map((t) => t.uriTemplate)).toEqual(["docs://handbook/{page}"]);
    expect(textOf(denied)).toContain(DENIAL);
    expect(mcpServer.resourceRequests.map((r) => r.method)).toEqual(["resources/templates/list"]);
  }, 180_000);

  it("KOBE-776 hidden built-ins load in Pi 1.10 (applied on its events, not while loading)", async () => {
    const { h, gateway } = await start();
    answerChecks(h);
    await run(h, RUN, THREAD, "hello", mcpOf({ templates: true }), ["write", "edit"]);
    expect(h.server.frames("pi.exited")).toEqual([]);
    const first = chatCalls(gateway.seen)[0] as SeenRequest;
    expect(toolNames(first)).not.toContain("write");
    expect(toolNames(first)).not.toContain("edit");
    expect(toolNames(first)).toEqual(
      expect.arrayContaining(["read", "bash", "list_mcp_resource_templates"]),
    );
  }, 180_000);
});

describe.skipIf(!PI_AVAILABLE || !EXECUTOR_BUILT)(
  "connector resources with kaiju-exec in real Pi (KOBE-1144, KOBE-1145)",
  () => {
    it("saves a resource image for a text-only model; the model gets the path", async () => {
      const { h, gateway } = await start({ exec: true });
      answerChecks(h);
      const steps = [{ name: "read_mcp_resource", args: { server: "docs", uri: IMAGE_URI } }];
      await run(h, RUN, THREAD, `steps: ${JSON.stringify(steps)}`, mcpOf(), undefined, false);
      const [image] = endsOf(h, RUN);
      expect(image?.result?.content?.some((c) => c.type === "image")).toBe(false);
      const text = textOf(image);
      expect(text).toMatch(
        new RegExp(
          `^\\[Binary resource ${IMAGE_URI} \\(image/png, \\d+B\\) saved to \\S+\\.png\\]$`,
        ),
      );
      const saved = /saved to (\S+)\]/.exec(text)?.[1] as string;
      expect(Buffer.compare(await readFile(saved), Buffer.from(PNG, "base64"))).toBe(0);
      // The model got the pointer, not the image.
      const body = (chatCalls(gateway.seen).at(-1) as SeenRequest).body ?? "";
      expect(body).toContain(`saved to ${saved}`);
      expect(body).not.toContain(PNG);
    }, 180_000);

    it("still shows the image to a model that accepts images", async () => {
      const { h } = await start({ exec: true });
      answerChecks(h);
      const steps = [{ name: "read_mcp_resource", args: { server: "docs", uri: IMAGE_URI } }];
      await run(h, RUN, THREAD, `steps: ${JSON.stringify(steps)}`, mcpOf(), undefined, true);
      const [image] = endsOf(h, RUN);
      expect(image?.result?.content).toContainEqual(
        expect.objectContaining({ type: "image", mimeType: "image/png", data: PNG }),
      );
    }, 180_000);

    it("caps a listing across all connectors at 1000 entries per connector", async () => {
      const many = Array.from({ length: 1005 }, (_, i) => ({
        uri: `docs://many/${i}`,
        name: `Doc ${i}`,
      }));
      const { h } = await start({ exec: true, resources: { ...RESOURCES, resources: many } });
      answerChecks(h);
      const steps = [{ name: "list_mcp_resources", args: {} }];
      await run(h, RUN, THREAD, `steps: ${JSON.stringify(steps)}`, mcpOf());
      const [list] = endsOf(h, RUN);
      const text = textOf(list);
      expect(text).toContain('{"truncated":[{"server":"docs","listed":1000,"omitted":5}]');
      const full = /\[Full output: (\S+) \(read it with offset\/limit\)\]/.exec(text)?.[1];
      const payload = JSON.parse(await readFile(full as string, "utf8")) as {
        resources: unknown[];
      };
      expect(payload.resources).toHaveLength(1000);
    }, 180_000);
  },
);
