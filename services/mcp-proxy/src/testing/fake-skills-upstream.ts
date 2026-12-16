import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A scripted modern (2026-07-28) MCP server that serves skills (KOBE-1016, SEP-2640), for the
 * proxy's skills tests: honest by default, with switches that make it lie the way the extension's
 * conformance scenarios do (a tampered file, a wrong size, an unlisted read target) and the way a
 * hostile server might (endless pages, a manifest that points outside the skill).
 */
export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

export interface FakeSkill {
  /** The entry `skills/list` and `skills/get` return. */
  entry: Record<string, unknown>;
  /** File bytes by URI, as `resources/read` serves them. */
  files: Map<string, Buffer>;
}

export const digestOf = (bytes: Buffer | string): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** An honest skill `name` with `SKILL.md` and the given supporting files (paths in the skill). */
export function fakeSkill(
  name: string,
  supporting: Record<string, string | Buffer> = {},
  options: { base?: string; description?: string } = {},
): FakeSkill {
  const description = options.description ?? `The ${name} skill.`;
  const dir = `${options.base ?? "skill://"}${name}/`;
  const files = new Map<string, Buffer>();
  files.set(
    `${dir}SKILL.md`,
    Buffer.from(`---\nname: ${name}\ndescription: ${description}\n---\n\nUse ${name}.\n`),
  );
  for (const [path, content] of Object.entries(supporting)) {
    files.set(`${dir}${path}`, Buffer.isBuffer(content) ? content : Buffer.from(content));
  }
  return {
    entry: {
      uri: `${dir}SKILL.md`,
      frontmatter: { name, description },
      resources: [...files].map(([uri, bytes]) => ({
        uri,
        digest: digestOf(bytes),
        size: bytes.byteLength,
      })),
    },
    files,
  };
}

export interface FakeSkillsOptions {
  /** Declare the extension in `server/discover` (default true). */
  declare?: boolean;
  skills?: FakeSkill[];
  /** Entries `skills/list` returns instead of the skills' own (raw, may be invalid). */
  listEntries?: unknown[];
  /** Page size for `skills/list` (cursor = start index as text); default: all in one page. */
  pageSize?: number;
  /** Always hand out another `skills/list` page. */
  endlessPages?: boolean;
  /** Serve these bytes for a URI instead of the real ones (a tampered file). */
  tamper?: Map<string, Buffer>;
  /** Serve every file as a base64 `blob` instead of `text`. */
  blobs?: boolean;
  /** Answer `skills/get` with this entry instead. */
  getEntry?: unknown;
  /** Answer this method with a JSON-RPC error code. */
  errors?: Record<string, number>;
}

export interface FakeSkillsReceived {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly headers: IncomingMessage["headers"];
}

export class FakeSkillsUpstream {
  readonly received: FakeSkillsReceived[] = [];
  options: FakeSkillsOptions = {};
  private server?: Server;

  get url(): string {
    const { port } = this.server?.address() as AddressInfo;
    return `http://127.0.0.1:${port}/mcp`;
  }

  methods(): string[] {
    return this.received.map((r) => r.method);
  }

  reads(): string[] {
    return this.received
      .filter((r) => r.method === "resources/read")
      .map((r) => String(r.params.uri));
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
        // 2026-07-28 results carry their resultType (server/discover is the exception).
        const reply =
          answer.result === undefined || method === "server/discover"
            ? answer
            : { result: { resultType: "complete", ...(answer.result as object) } };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...reply }));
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
    const skills = o.skills ?? [];
    switch (method) {
      case "server/discover":
        return {
          result: {
            supportedVersions: ["2026-07-28"],
            capabilities: {
              tools: {},
              resources: {},
              ...(o.declare === false ? {} : { extensions: { [SKILLS_EXTENSION]: {} } }),
            },
            _meta: { "io.modelcontextprotocol/serverInfo": { name: "skills-fake", version: "1" } },
          },
        };
      case "tools/list":
        return { result: { tools: [], ttlMs: 0, cacheScope: "private" } };
      case "skills/list": {
        const all = o.listEntries ?? skills.map((s) => s.entry);
        const start = typeof params.cursor === "string" ? Number(params.cursor) : 0;
        const end = start + (o.pageSize ?? all.length);
        const more = o.endlessPages === true || end < all.length;
        return {
          result: {
            skills: all.slice(start, end),
            ...(more ? { nextCursor: String(end) } : {}),
            ttlMs: 0,
            cacheScope: "private",
          },
        };
      }
      case "skills/get": {
        if (o.getEntry !== undefined) return { result: { skill: o.getEntry } };
        const found = skills.find((s) => s.entry.uri === params.uri);
        return found
          ? { result: { skill: found.entry, ttlMs: 0, cacheScope: "private" } }
          : { error: { code: -32602, message: "unknown skill" } };
      }
      case "resources/read": {
        const uri = String(params.uri);
        const bytes =
          o.tamper?.get(uri) ?? skills.map((s) => s.files.get(uri)).find((b) => b !== undefined);
        if (bytes === undefined) return { error: { code: -32002, message: "not found" } };
        return {
          result: {
            contents: [
              o.blobs === true
                ? { uri, mimeType: "application/octet-stream", blob: bytes.toString("base64") }
                : { uri, mimeType: "text/markdown", text: bytes.toString("utf8") },
            ],
            ttlMs: 0,
            cacheScope: "private",
          },
        };
      }
      default:
        return { error: { code: -32601, message: "nope" } };
    }
  }
}
