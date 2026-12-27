import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for mcp-proxy in front of one connector with many tools (KOBE-1067 real-Pi tests):
 * Streamable HTTP, JSON responses only (no SSE), MCP 2025-11-25 with `initialize`. Every path is
 * the one connector, so Pi's per-connector URL (`/v1/mcp/<id>`) reaches it. `calls` records each
 * `tools/call` it was asked to run, which a test compares with what the server allowed.
 */
export interface FixtureTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface FixtureCall {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
}

/** KOBE-1121: resources the fixture offers (declares `resources: {}` when given). */
export interface FixtureResources {
  readonly resources: readonly Record<string, unknown>[];
  readonly templates?: readonly Record<string, unknown>[];
  /** `resources/read` answers by URI; an unknown URI is a -32002 error. */
  readonly contents: Readonly<Record<string, readonly Record<string, unknown>[]>>;
}

export interface FixtureResourceRequest {
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export interface FixtureMcpServer {
  readonly url: string;
  /** Every `resources/*` request it was asked to serve (KOBE-1121). */
  readonly resourceRequests: FixtureResourceRequest[];
  readonly tools: readonly FixtureTool[];
  readonly calls: FixtureCall[];
  /** Authorization headers it saw (the session token Pi read with its `!cat` command). */
  readonly authorizations: string[];
  close(): Promise<void>;
}

/** The subjects of the fixture's tools: a CRM-and-operations connector like many real ones. */
const SUBJECTS = [
  ["weather_forecast", "the weather forecast for a city, by day, with temperature and rain"],
  ["stock_quote", "the latest stock quote for a ticker symbol, with the day's change"],
  ["customer", "a customer record by id: name, plan, owner, open tickets and renewal date"],
  ["invoice", "an invoice by number: lines, totals, tax, due date and payment state"],
  ["order", "a sales order by id: items, quantities, shipping address and fulfilment state"],
  ["shipment", "a shipment's tracking events by tracking number, newest first"],
  ["ticket", "a support ticket by id: subject, requester, priority, status and the thread"],
  ["contract", "a contract by id: parties, term, renewal clause and signed PDF link"],
  ["employee", "an employee directory entry: title, team, manager, location and phone"],
  ["meeting_room", "meeting rooms free in a building for a time range, with their size"],
  ["expense_report", "an expense report by id: items, receipts, approver and payout state"],
  ["purchase_order", "a purchase order by number: supplier, lines, approvals and delivery"],
  ["inventory_level", "stock on hand for a product in each warehouse, with reorder point"],
  ["product", "a product catalog entry: name, SKU, price list, variants and description"],
  ["lead", "a sales lead by id: source, score, company, contact and next step"],
] as const;

/** 30 tools: `get_<subject>` and `search_<subject>s`, with schemas the size real servers send. */
export function fixtureTools(): FixtureTool[] {
  return SUBJECTS.flatMap(([subject, what]) => [
    {
      name: `get_${subject}`,
      description: `Get ${what}. Returns JSON. Use search_${subject}s first when you only know a name.`,
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: `The ${subject.replaceAll("_", " ")} id or key.` },
          city: { type: "string", description: "A city name, where the record is per place." },
          fields: {
            type: "array",
            items: { type: "string" },
            description: "Fields to return; all when absent.",
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: `search_${subject}s`,
      description: `Search ${what.replace(/^(a|an|the) /, "")} records by free text. Returns up to limit matches, newest first, each with its id.`,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Free text to match." },
          limit: { type: "integer", minimum: 1, maximum: 100, description: "At most this many." },
          cursor: { type: "string", description: "The next page's cursor from a previous call." },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  ]);
}

function reply(res: ServerResponse, id: unknown, result: unknown): void {
  const body = JSON.stringify({ jsonrpc: "2.0", id, result });
  res.writeHead(200, { "content-type": "application/json" }).end(body);
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err as Error);
      }
    });
  });
}

function replyError(res: ServerResponse, id: unknown, code: number, message: string): void {
  const body = JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
  res.writeHead(200, { "content-type": "application/json" }).end(body);
}

export async function startFixtureMcpServer(
  tools: readonly FixtureTool[] = fixtureTools(),
  resources?: FixtureResources,
): Promise<FixtureMcpServer> {
  const calls: FixtureCall[] = [];
  const resourceRequests: FixtureResourceRequest[] = [];
  const authorizations: string[] = [];
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      res.writeHead(req.method === "DELETE" ? 200 : 405).end();
      return;
    }
    authorizations.push(req.headers.authorization ?? "");
    const message = (await readJson(req)) as {
      id?: unknown;
      method?: string;
      params?: Record<string, unknown>;
    };
    if (message.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    switch (message.method) {
      case "initialize":
        reply(res, message.id, {
          protocolVersion: "2025-11-25",
          capabilities: resources === undefined ? { tools: {} } : { tools: {}, resources: {} },
          serverInfo: { name: "kaiju-fixture", version: "1.0.0" },
          instructions: "Company records: customers, orders, invoices, tickets and more.",
        });
        return;
      case "tools/list":
        reply(res, message.id, { tools });
        return;
      case "tools/call": {
        const name = String(message.params?.name ?? "");
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>;
        calls.push({ name, arguments: args });
        reply(res, message.id, {
          content: [{ type: "text", text: `fixture ran ${name} ${JSON.stringify(args)}` }],
        });
        return;
      }
      case "resources/list":
      case "resources/templates/list":
      case "resources/read": {
        if (resources === undefined) break;
        const params = message.params ?? {};
        resourceRequests.push({ method: message.method, params });
        if (message.method === "resources/list") {
          reply(res, message.id, { resources: resources.resources });
        } else if (message.method === "resources/templates/list") {
          reply(res, message.id, { resourceTemplates: resources.templates ?? [] });
        } else {
          const contents = resources.contents[String(params.uri ?? "")];
          if (contents === undefined) replyError(res, message.id, -32002, "Resource not found");
          else reply(res, message.id, { contents });
        }
        return;
      }
      case "ping":
        reply(res, message.id, {});
        return;
    }
    replyError(res, message.id, -32601, "Method not found");
  };
  const server: Server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(400).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    resourceRequests,
    tools,
    calls,
    authorizations,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
