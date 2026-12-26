import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  acceptedContent,
  createMcpHandler,
  inputRequired,
  legacyStatelessFallback,
  McpServer,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import type { SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import { z } from "zod";

/**
 * A real MCP server built on the official server SDK 2.5 (tests only, KOBE-1011), served over
 * node:http so the proxy's upstream client reaches it through its real dispatcher:
 * - `modern`: 2026-07-28 only (`createMcpHandler`, legacy requests rejected);
 * - `legacy`: 2025-era only (the SDK's stateless legacy serving, no `server/discover`);
 * - `dual`: both eras from one endpoint (`createMcpHandler`'s default).
 * Tools: `echo` (answers `echo:<arguments JSON>`), `regional` (declares `x-mcp-header` Region,
 * KOBE-1013) and `confirm` (asks for input on the modern era). With `skills` set (KOBE-1016)
 * it also serves that skills catalog (the SDK's SEP-2640 extension).
 */
export type SdkUpstreamMode = "modern" | "legacy" | "dual";

export interface SdkReceived {
  readonly httpMethod: string;
  /** The JSON-RPC method, or `response` for anything else. */
  readonly method: string;
  readonly headers: IncomingMessage["headers"];
  readonly body: Record<string, unknown> | undefined;
}

/** KOBE-985: what the `slow` tool saw. */
export interface SlowLog {
  /** `progressToken`s the calls carried. */
  readonly tokens: unknown[];
  /** Calls whose request signal fired before they finished. */
  aborted: number;
}

/** KOBE-986: what the input-asking tools saw on each round. */
export interface InputLog {
  readonly rounds: { readonly responses: unknown; readonly state: unknown }[];
}

/**
 * KOBE-1120: resources to serve: `docs://readme` (text), `data://pixel` (blob), `docs://big`
 * (`bigBytes` of text), an MCP Apps `ui://app/view`, and the templates `docs://{path}` and
 * `ui://app/{id}`. Every read is recorded in `reads` (with its `Mcp-Name` header via `received`).
 */
export interface SdkResources {
  readonly bigBytes: number;
  readonly reads: string[];
}

function registerResources(server: McpServer, resources: SdkResources): void {
  const text = (uri: URL, value: string) => ({
    contents: [{ uri: uri.href, mimeType: "text/plain", text: value }],
  });
  server.registerResource("readme", "docs://readme", { mimeType: "text/plain" }, (uri) => {
    resources.reads.push(uri.href);
    return text(uri, "Read me.");
  });
  server.registerResource("pixel", "data://pixel", { mimeType: "image/png" }, (uri) => {
    resources.reads.push(uri.href);
    return { contents: [{ uri: uri.href, mimeType: "image/png", blob: "iVBORw0KGgo=" }] };
  });
  server.registerResource("big", "docs://big", { mimeType: "text/plain" }, (uri) => {
    resources.reads.push(uri.href);
    return text(uri, "x".repeat(resources.bigBytes));
  });
  server.registerResource(
    "view",
    "ui://app/view",
    { mimeType: "text/html;profile=mcp-app" },
    (uri) => ({ contents: [{ uri: uri.href, mimeType: "text/html", text: "<p>app</p>" }] }),
  );
  server.registerResource(
    "doc",
    new ResourceTemplate("docs://{path}", { list: undefined }),
    { description: "A document by path", mimeType: "text/plain" },
    (uri) => {
      resources.reads.push(uri.href);
      return text(uri, `doc:${uri.href}`);
    },
  );
  server.registerResource(
    "app",
    new ResourceTemplate("ui://app/{id}", { list: undefined }),
    { mimeType: "text/html;profile=mcp-app" },
    (uri) => text(uri, "app"),
  );
}

function mcpServer(
  skills: SkillsExtension | undefined,
  slow: SlowLog,
  input: InputLog,
  resources?: SdkResources,
): McpServer {
  const server = new McpServer({ name: "sdk-upstream", version: "1.0.0" });
  skills?.attach(server);
  if (resources !== undefined) registerResources(server, resources);
  server.registerTool(
    "echo",
    { description: "Echoes its arguments.", inputSchema: z.object({ id: z.number().optional() }) },
    (args) => ({ content: [{ type: "text", text: `echo:${JSON.stringify(args)}` }] }),
  );
  // KOBE-1013: `region` also travels as the Mcp-Param-Region header (x-mcp-header).
  server.registerTool(
    "regional",
    {
      description: "Answers with its region.",
      inputSchema: z.object({ region: z.string().meta({ "x-mcp-header": "Region" }) }),
    },
    (args) => ({ content: [{ type: "text", text: `region:${args.region}` }] }),
  );
  // KOBE-985: reports progress three times, then waits until the request is cancelled.
  server.registerTool(
    "slow",
    { description: "Works for a long time.", inputSchema: z.object({}) },
    async (_args, ctx) => {
      const token = ctx.mcpReq._meta?.progressToken;
      slow.tokens.push(token);
      for (let i = 1; i <= 3 && token !== undefined; i += 1) {
        await ctx.mcpReq.notify({
          method: "notifications/progress",
          params: { progressToken: token, progress: i, total: 10, message: `step ${i}` },
        });
      }
      await new Promise<void>((resolve) => {
        if (ctx.mcpReq.signal.aborted) resolve();
        ctx.mcpReq.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      slow.aborted += 1;
      return { content: [{ type: "text", text: "stopped" }] };
    },
  );
  // KOBE-986: asks the member to confirm (form mode), then answers with what came back.
  server.registerTool(
    "confirm",
    { description: "Asks the member to confirm.", inputSchema: z.object({}) },
    (_args, ctx) => {
      input.rounds.push({
        responses: ctx.mcpReq.inputResponses,
        state: ctx.mcpReq.requestState(),
      });
      const responses = ctx.mcpReq.inputResponses;
      if (responses?.ok !== undefined) {
        const accepted = acceptedContent(responses, "ok");
        const action = (responses.ok as { action?: string }).action;
        return {
          content: [{ type: "text", text: `answer:${action}:${JSON.stringify(accepted ?? null)}` }],
        };
      }
      return inputRequired({
        inputRequests: {
          ok: inputRequired.elicit({
            message: "Sure?",
            requestedSchema: z.object({ ok: z.boolean() }),
          }),
        },
        requestState: "round-1",
      });
    },
  );
  // KOBE-986: asks the member to open a page (URL mode) on the server's own host.
  server.registerTool(
    "sign",
    {
      description: "Asks the member to sign on a page.",
      inputSchema: z.object({ url: z.string() }),
    },
    (args, ctx) => {
      input.rounds.push({ responses: ctx.mcpReq.inputResponses, state: ctx.mcpReq.requestState() });
      const done = ctx.mcpReq.inputResponses?.page as { action?: string } | undefined;
      if (done !== undefined) {
        return { content: [{ type: "text", text: `signed:${done.action}` }] };
      }
      return inputRequired({
        inputRequests: {
          page: inputRequired.elicitUrl({ message: "Sign the form", url: args.url }),
        },
      });
    },
  );
  return server;
}

export class SdkUpstream {
  readonly received: SdkReceived[] = [];
  /** KOBE-985: the `slow` tool's calls. */
  readonly slow: SlowLog = { tokens: [], aborted: 0 };
  /** KOBE-986: the `confirm` and `sign` tools' rounds. */
  readonly input: InputLog = { rounds: [] };
  /** A skills catalog to serve (KOBE-1016); set before the first request. */
  skills?: SkillsExtension;
  /** Resources to serve (KOBE-1120); set before the first request. */
  resources?: SdkResources;
  /** Answer every POST with this HTTP status instead (e.g. 401), before the SDK sees it. */
  status?: number;
  private server?: Server;
  private readonly handle: (request: Request) => Promise<Response>;
  private readonly close: () => Promise<void>;

  constructor(readonly mode: SdkUpstreamMode) {
    const factory = () => mcpServer(this.skills, this.slow, this.input, this.resources);
    const silent = {};
    if (mode === "legacy") {
      const legacy = legacyStatelessFallback(factory, () => undefined);
      this.handle = (request) => legacy(request);
      this.close = () => Promise.resolve();
    } else {
      const handler = createMcpHandler(factory, {
        legacy: mode === "modern" ? "reject" : "stateless",
        onerror: () => undefined,
        logger: silent,
      });
      this.handle = (request) => handler.fetch(request);
      this.close = () => handler.close();
    }
  }

  get url(): string {
    const { port } = this.server?.address() as AddressInfo;
    return `http://127.0.0.1:${port}/mcp`;
  }

  methods(): string[] {
    return this.received.map((r) => r.method);
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.serve(req, res));
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    return this;
  }

  async stop(): Promise<void> {
    await this.close();
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);
    let body: Record<string, unknown> | undefined;
    try {
      body = raw.length === 0 ? undefined : (JSON.parse(raw.toString("utf8")) as typeof body);
    } catch {
      body = undefined;
    }
    this.received.push({
      httpMethod: req.method ?? "",
      method: typeof body?.method === "string" ? body.method : "response",
      headers: req.headers,
      body,
    });
    if (this.status !== undefined && req.method === "POST") {
      res.writeHead(this.status).end();
      return;
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(name, value);
    }
    // The request ends when the client goes away (KOBE-985: a modern-era cancellation).
    const gone = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) gone.abort();
    });
    const request = new Request(`http://127.0.0.1${req.url ?? "/"}`, {
      method: req.method ?? "GET",
      headers,
      signal: gone.signal,
      ...(req.method === "POST" ? { body: raw } : {}),
    });
    const response = await this.handle(request);
    res.writeHead(response.status, Object.fromEntries(response.headers.entries()));
    if (response.body) {
      try {
        for await (const chunk of response.body) res.write(chunk);
      } catch {
        // The client went away mid-stream.
      }
    }
    res.end();
  }
}
