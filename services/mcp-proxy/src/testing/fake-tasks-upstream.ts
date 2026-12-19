import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A scripted modern (2026-07-28) MCP server that answers `tools/call` with a task (KOBE-987, the
 * Tasks extension `io.modelcontextprotocol/tasks`, SEP-2663), for the proxy's tasks tests. It
 * returns a task only to a client that declared the extension in the request's `_meta`, as the
 * extension requires; `tasks/get` walks through `states`, `tasks/cancel` acknowledges.
 */
export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

export interface FakeTasksOptions {
  /** Declare the extension in `server/discover` (default true). */
  declare?: boolean;
  /** The created task's fields (merged over the defaults). */
  created?: Record<string, unknown>;
  /** What successive `tasks/get` calls return (the last one repeats). */
  states?: Record<string, unknown>[];
  /** Answer this method with a JSON-RPC error code. */
  errors?: Record<string, number>;
}

export interface FakeTasksReceived {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly headers: IncomingMessage["headers"];
}

const CAPS = "io.modelcontextprotocol/clientCapabilities";

export class FakeTasksUpstream {
  readonly received: FakeTasksReceived[] = [];
  options: FakeTasksOptions = {};
  private gets = 0;
  private server?: Server;

  get url(): string {
    const { port } = this.server?.address() as AddressInfo;
    return `http://127.0.0.1:${port}/mcp`;
  }

  methods(): string[] {
    return this.received.map((r) => r.method);
  }

  reset(options: FakeTasksOptions = {}): void {
    this.options = options;
    this.received.length = 0;
    this.gets = 0;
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

  private declared(params: Record<string, unknown>): boolean {
    const meta = params._meta as Record<string, unknown> | undefined;
    const caps = meta?.[CAPS] as { extensions?: Record<string, unknown> } | undefined;
    return caps?.extensions?.[TASKS_EXTENSION] !== undefined;
  }

  private answer(method: string, params: Record<string, unknown>): Record<string, unknown> {
    const o = this.options;
    const code = o.errors?.[method];
    if (code !== undefined) return { error: { code, message: "scripted error" } };
    const now = new Date().toISOString();
    switch (method) {
      case "server/discover":
        return {
          result: {
            supportedVersions: ["2026-07-28"],
            capabilities: {
              tools: {},
              ...(o.declare === false ? {} : { extensions: { [TASKS_EXTENSION]: {} } }),
            },
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "tasks-fake", version: "1" } },
          },
        };
      case "tools/list":
        return { result: { resultType: "complete", tools: [], ttlMs: 0, cacheScope: "private" } };
      case "tools/call":
        if (!this.declared(params)) {
          return {
            result: {
              resultType: "complete",
              content: [{ type: "text", text: "done at once" }],
            },
          };
        }
        return {
          result: {
            resultType: "task",
            taskId: "task-1",
            status: "working",
            createdAt: now,
            lastUpdatedAt: now,
            ttlMs: 3_600_000,
            pollIntervalMs: 5_000,
            ...o.created,
          },
        };
      case "tasks/get": {
        const states = o.states ?? [{ status: "working" }];
        const state = states[Math.min(this.gets, states.length - 1)] ?? { status: "working" };
        this.gets += 1;
        return {
          result: {
            resultType: "complete",
            taskId: params.taskId,
            createdAt: now,
            lastUpdatedAt: now,
            ttlMs: 3_600_000,
            ...state,
          },
        };
      }
      case "tasks/cancel":
        return { result: { resultType: "complete" } };
      default:
        return { error: { code: -32601, message: "Method not found" } };
    }
  }
}
