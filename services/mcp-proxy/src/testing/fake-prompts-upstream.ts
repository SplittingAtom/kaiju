import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A scripted modern (2026-07-28) MCP server with prompts (KOBE-988), for the proxy's prompt
 * tests: `prompts/list` pages `pageSize` prompts at a time (with `ttlMs`/`cacheScope`, as the
 * 2026-07-28 listing carries them), `prompts/get` answers `messages[name]` (or the default text
 * built from the arguments), `completion/complete` answers `completions`.
 */
export interface FakePromptsOptions {
  prompts?: Record<string, unknown>[];
  pageSize?: number;
  /** `prompts/get` messages per prompt name; default: one user text message. */
  messages?: Record<string, unknown[]>;
  completions?: string[];
  /** Answer this method with a JSON-RPC error code. */
  errors?: Record<string, number>;
}

export interface FakePromptsReceived {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly headers: IncomingMessage["headers"];
}

export class FakePromptsUpstream {
  readonly received: FakePromptsReceived[] = [];
  options: FakePromptsOptions = {};
  private server?: Server;

  get url(): string {
    const { port } = this.server?.address() as AddressInfo;
    return `http://127.0.0.1:${port}/mcp`;
  }

  methods(): string[] {
    return this.received.map((r) => r.method);
  }

  reset(options: FakePromptsOptions = {}): void {
    this.options = options;
    this.received.length = 0;
  }

  async start(): Promise<this> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as {
          id?: unknown;
          method?: string;
          params?: Record<string, unknown>;
        };
        const method = body.method ?? "response";
        this.received.push({ method, params: body.params ?? {}, headers: req.headers });
        const answer = this.answer(method, body.params ?? {});
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...answer }));
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, "127.0.0.1", resolve));
    return this;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }

  private answer(method: string, params: Record<string, unknown>): Record<string, unknown> {
    const o = this.options;
    const code = o.errors?.[method];
    if (code !== undefined) return { error: { code, message: "scripted error" } };
    switch (method) {
      case "server/discover":
        return {
          result: {
            supportedVersions: ["2026-07-28"],
            capabilities: { tools: {}, prompts: {}, completions: {} },
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "prompts-fake", version: "1" } },
          },
        };
      case "prompts/list": {
        const all = o.prompts ?? [];
        const size = o.pageSize ?? all.length;
        const start = typeof params.cursor === "string" ? Number(params.cursor) : 0;
        const page = all.slice(start, start + Math.max(size, 1));
        const nextStart = start + page.length;
        return {
          result: {
            resultType: "complete",
            prompts: page,
            ttlMs: 60_000,
            cacheScope: "public",
            ...(nextStart < all.length ? { nextCursor: String(nextStart) } : {}),
          },
        };
      }
      case "prompts/get": {
        const name = String(params.name);
        const args = (params.arguments ?? {}) as Record<string, string>;
        const messages = o.messages?.[name] ?? [
          {
            role: "user",
            content: { type: "text", text: `Run ${name} with ${JSON.stringify(args)}` },
          },
        ];
        return { result: { resultType: "complete", description: "d", messages } };
      }
      case "completion/complete":
        return {
          result: {
            resultType: "complete",
            completion: { values: o.completions ?? [], hasMore: false },
          },
        };
      default:
        return { error: { code: -32601, message: "Method not found" } };
    }
  }
}
