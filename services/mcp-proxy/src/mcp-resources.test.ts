import { createHash, randomUUID } from "node:crypto";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { GIT_BUILTIN_CONNECTOR_ID, canonicalJson } from "@kaiju/protocol";
import { generateSessionKeyPair, signSessionToken } from "@kaiju/session-token";
import { createApp } from "./app.js";
import { DEFAULT_LIMITS, type Limits } from "./config.js";
import { NO_GRANTS, type CredentialResolver } from "./credentials.js";
import { createLimiter } from "./limits.js";
import type {
  PolicyServer,
  ResourceDecision,
  ResourceQuery,
  ServerAnswer,
  ToolsResponse,
} from "./server-client.js";
import { SdkUpstream, type SdkUpstreamMode } from "./testing/sdk-upstream.js";
import { createUpstreamClient, type UpstreamClient } from "./upstream.js";

/**
 * KOBE-1120 (RS-2) through the sandbox-facing route against real SDK 2.5 servers in both eras
 * (2026-07-28 modern, 2025 legacy, and one serving both): `initialize` declares resources only
 * when the server says so; `resources/list`, `resources/templates/list` and `resources/read` are
 * decided by the (fake) server first and forwarded with the attached credential; reads are
 * capped; `ui://`, malformed URIs and (modern era) URIs that cannot be `Mcp-Name` headers are
 * refused before anything reaches the upstream.
 */
const PAIR = generateSessionKeyPair();
const SANDBOX = randomUUID();
const CONNECTOR = randomUUID();
const THREAD = randomUUID();
const MIB = 1024 * 1024;

function token(): string {
  const now = Math.floor(Date.now() / 1000);
  return signSessionToken(
    {
      iss: "kobe-server",
      aud: "kobe.mcp-proxy",
      sub: SANDBOX,
      team_id: randomUUID(),
      user_id: randomUUID(),
      iat: now,
      exp: now + 600,
      jti: `t-${randomUUID()}`,
    },
    PAIR.signing,
  );
}

const sha = (v: unknown) => createHash("sha256").update(canonicalJson(v)).digest("hex");

const DOC_TEMPLATE = {
  uriTemplate: "docs://{path}",
  name: "doc",
  description: "A document by path",
  mimeType: "text/plain",
};

class Server implements Pick<PolicyServer, "listTools" | "kaijuList" | "decideResource"> {
  url = "";
  resources = true;
  maxBytes = 4 * MIB;
  templates: Record<string, unknown>[] = [DOC_TEMPLATE];
  readonly asked: ResourceQuery[] = [];
  next: ((q: ResourceQuery) => ServerAnswer<ResourceDecision>) | undefined;

  listTools(): Promise<ServerAnswer<ToolsResponse>> {
    return Promise.resolve({
      ok: true,
      value: {
        connector: { id: CONNECTOR, name: "docs" },
        tools: [],
        ...(this.resources ? { resources: true } : {}),
      },
    });
  }

  kaijuList(): Promise<ServerAnswer<ToolsResponse>> {
    return Promise.resolve({
      ok: true,
      value: {
        connector: { id: GIT_BUILTIN_CONNECTOR_ID, name: "git" },
        tools: [],
        resources: true,
      },
    });
  }

  decideResource(_t: string, q: ResourceQuery): Promise<ServerAnswer<ResourceDecision>> {
    this.asked.push(q);
    if (this.next) return Promise.resolve(this.next(q));
    return Promise.resolve({
      ok: true,
      value: {
        decision: "allow",
        op: q.op,
        connector: { id: q.connectorId, name: "docs", url: this.url, auth_kind: "api_key" },
        tool: { pi_name: "read_mcp_resource" },
        input_sha256: sha({ server: "docs", ...(q.uri === undefined ? {} : { uri: q.uri }) }),
        reason: "risk_read",
        ...(q.op === "resource_read" ? { max_bytes: this.maxBytes } : {}),
        ...(q.op === "resource_templates" ? { templates: this.templates } : {}),
      },
    });
  }
}

const SITE_KEY = "site-key-never-in-results";
const SITE_CREDENTIAL: CredentialResolver = {
  headersFor: () =>
    Promise.resolve({
      ok: true,
      headers: { authorization: `Bearer ${SITE_KEY}` },
      credential: "site",
    }),
};

const upstreams = new Map<SdkUpstreamMode, SdkUpstream>();
let client: UpstreamClient;
let server: Server;

function app(limits: Partial<Limits> = {}, credentials: CredentialResolver = SITE_CREDENTIAL) {
  return createApp({
    sessionVerifyKeys: PAIR.verify,
    server: server as unknown as PolicyServer,
    upstream: client,
    credentials,
    limiter: createLimiter({
      burst: 100,
      perSecond: 100,
      callsPerSandbox: 8,
      maxConcurrentCalls: 32,
    }),
    limits: { ...DEFAULT_LIMITS, upstreamTimeoutMs: 5_000, ...limits },
    log: pino({ level: "silent" }),
  });
}

async function rpc(
  method: string,
  params: Record<string, unknown> = {},
  options: { app?: ReturnType<typeof app>; connector?: string } = {},
) {
  const res = await (options.app ?? app()).request(`/v1/mcp/${options.connector ?? CONNECTOR}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token()}`,
      "content-type": "application/json",
      "kaiju-thread-id": THREAD,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) as Record<string, any> };
}

const use = (mode: SdkUpstreamMode) => {
  const up = upstreams.get(mode) as SdkUpstream;
  server.url = up.url;
  up.received.length = 0;
  up.resources?.reads.splice(0);
  return up;
};

beforeAll(async () => {
  const ports: number[] = [];
  for (const mode of ["modern", "legacy", "dual"] as const) {
    const up = new SdkUpstream(mode);
    up.resources = { bigBytes: 2 * MIB, reads: [] };
    await up.start();
    ports.push(Number(new URL(up.url).port));
    upstreams.set(mode, up);
  }
  client = createUpstreamClient({
    policy: {
      allowInsecureHttp: true,
      allowedPorts: ports,
      allowedInternalCidrs: [],
      deniedCidrs: [],
    },
    maxResponseBytes: 1024 * 1024,
    addresses: withTestLoopback(),
    legacyVerdictTtlMs: 0,
  });
});
afterAll(async () => {
  await client.close();
  for (const up of upstreams.values()) await up.stop();
});
beforeEach(() => {
  server = new Server();
});

describe("initialize", () => {
  it("declares resources only when the server says they are on", async () => {
    use("modern");
    const on = await rpc("initialize", { protocolVersion: "2025-11-25" });
    expect(on.json.result.capabilities).toEqual({ tools: { listChanged: false }, resources: {} });
    server.resources = false;
    const off = await rpc("initialize", { protocolVersion: "2025-11-25" });
    expect(off.json.result.capabilities).toEqual({ tools: { listChanged: false } });
  });

  it("never declares resources for a built-in connector, and refuses their requests", async () => {
    const init = await rpc("initialize", {}, { connector: GIT_BUILTIN_CONNECTOR_ID });
    expect(init.json.result.capabilities.resources).toBeUndefined();
    const list = await rpc("resources/list", {}, { connector: GIT_BUILTIN_CONNECTOR_ID });
    expect(list.json.error.code).toBe(-32601);
    expect(server.asked).toEqual([]);
  });
});

describe.each(["modern", "legacy", "dual"] as const)("a %s upstream", (mode) => {
  it("lists resources after the server's decision, leaving out ui:// and _meta", async () => {
    const up = use(mode);
    const { json } = await rpc("resources/list", { _meta: { "kobe.dev/tool_call_id": "tc-1" } });
    expect(server.asked[0]).toEqual({
      connectorId: CONNECTOR,
      op: "resource_list",
      threadId: THREAD,
      toolCallId: "tc-1",
    });
    const uris = (json.result.resources as { uri: string }[]).map((r) => r.uri).sort();
    expect(uris).toEqual(["data://pixel", "docs://big", "docs://readme"]);
    expect(JSON.stringify(json)).not.toContain("_meta");
    const listed = up.received.find((r) => r.method === "resources/list");
    expect(listed?.headers.authorization).toBe(`Bearer ${SITE_KEY}`);
  });

  it("lists only the approved templates", async () => {
    use(mode);
    const all = await rpc("resources/templates/list");
    expect(all.json.result.resourceTemplates).toEqual([expect.objectContaining(DOC_TEMPLATE)]);
    server.templates = [];
    const none = await rpc("resources/templates/list");
    expect(none.json.result.resourceTemplates).toEqual([]);
    server.templates = [{ ...DOC_TEMPLATE, description: "changed since approval" }];
    const drifted = await rpc("resources/templates/list");
    expect(drifted.json.result.resourceTemplates).toEqual([]);
  });

  it("reads text and blobs (and template URIs), never leaking the credential", async () => {
    const up = use(mode);
    const text = await rpc("resources/read", { uri: "docs://readme" });
    expect(text.json.result.contents).toEqual([
      { uri: "docs://readme", mimeType: "text/plain", text: "Read me." },
    ]);
    const blob = await rpc("resources/read", { uri: "data://pixel" });
    expect(blob.json.result.contents[0]).toMatchObject({
      mimeType: "image/png",
      blob: "iVBORw0KGgo=",
    });
    const templated = await rpc("resources/read", { uri: "docs://notes" });
    expect(templated.json.result.contents[0].text).toBe("doc:docs://notes");
    expect(up.resources?.reads).toEqual(["docs://readme", "data://pixel", "docs://notes"]);
    for (const r of [text, blob, templated]) expect(r.text).not.toContain(SITE_KEY);
    expect(server.asked.map((q) => q.uri)).toEqual([
      "docs://readme",
      "data://pixel",
      "docs://notes",
    ]);
  });

  it("refuses a read over the allow's cap with the sizes", async () => {
    use(mode);
    server.maxBytes = 1 * MIB;
    const { json } = await rpc("resources/read", { uri: "docs://big" });
    expect(json.error.message).toMatch(/larger than Kaiju passes on \(.*limit 1 MB\)/);
    expect(json.result).toBeUndefined();
  });
});

describe("the size cap", () => {
  it("reads within the cap in full", async () => {
    use("modern");
    server.maxBytes = 3 * MIB;
    const { json } = await rpc("resources/read", { uri: "docs://big" });
    expect((json.result.contents[0].text as string).length).toBe(2 * MIB);
  });

  it("never passes on more than the chart's ceiling, whatever the allow says", async () => {
    use("modern");
    server.maxBytes = 64 * MIB;
    const { json } = await rpc(
      "resources/read",
      { uri: "docs://big" },
      {
        app: app({ resourceReadCeilingBytes: 1 * MIB }),
      },
    );
    expect(json.error.message).toMatch(/limit 1 MB/);
  });

  it("cuts the stream of a far larger answer (no buffering past the cap)", async () => {
    const up = use("modern");
    up.resources = { bigBytes: 8 * MIB, reads: [] };
    server.maxBytes = 1 * MIB;
    const { json } = await rpc("resources/read", { uri: "docs://big" });
    expect(json.error.message).toBe("This resource is larger than Kaiju passes on (limit 1 MB).");
    up.resources = { bigBytes: 2 * MIB, reads: [] };
  });
});

describe("refusals", () => {
  it("refuses ui:// and malformed URIs before the server or the upstream is asked", async () => {
    const up = use("modern");
    for (const uri of [
      "ui://app/view",
      "UI://app/view",
      "",
      "no-scheme",

      `docs://${"a".repeat(2050)}`,
    ]) {
      const { json } = await rpc("resources/read", { uri });
      expect(json.error.code).toBe(-32602);
    }
    const missing = await rpc("resources/read", {});
    expect(missing.json.error.code).toBe(-32602);
    expect(server.asked).toEqual([]);
    expect(up.received.filter((r) => r.method === "resources/read")).toEqual([]);
  });

  it("refuses on the 2026-07-28 era a URI that cannot be an Mcp-Name header; sends it on 2025", async () => {
    const modern = use("modern");
    const refused = await rpc("resources/read", { uri: "docs://café" });
    expect(refused.json.error.message).toMatch(/cannot be sent that way/);
    expect(modern.received.filter((r) => r.method === "resources/read")).toEqual([]);
    const legacy = use("legacy");
    const sent = await rpc("resources/read", { uri: "docs://café" });
    expect(sent.json.result.contents[0].text).toMatch(/^doc:docs:\/\//);
    expect(legacy.received.some((r) => r.method === "resources/read")).toBe(true);
  });

  it("sends a read's URI as the Mcp-Name header on the 2026-07-28 era", async () => {
    const up = use("modern");
    await rpc("resources/read", { uri: "docs://readme" });
    const read = up.received.find((r) => r.method === "resources/read");
    expect(read?.headers["mcp-name"]).toBe("docs://readme");
  });

  it("forwards nothing on a deny, and says why", async () => {
    const up = use("modern");
    server.next = () => ({
      ok: true,
      value: { decision: "deny", code: "not_available", message: "docs offers no resources here." },
    });
    const { json } = await rpc("resources/read", { uri: "docs://readme" });
    expect(json.error.message).toBe("Kaiju denied this request: docs offers no resources here.");
    expect(up.received).toEqual([]);
  });

  it("refuses an allow for a different URI, operation or connector", async () => {
    const up = use("modern");
    const allowFor = (patch: Partial<Extract<ResourceDecision, { decision: "allow" }>>) => () =>
      ({
        ok: true,
        value: {
          decision: "allow",
          op: "resource_read",
          connector: { id: CONNECTOR, name: "docs", url: up.url, auth_kind: "none" },
          tool: { pi_name: "read_mcp_resource" },
          input_sha256: sha({ server: "docs", uri: "docs://readme" }),
          reason: "risk_read",
          max_bytes: MIB,
          ...patch,
        },
      }) as ServerAnswer<ResourceDecision>;
    for (const patch of [
      { input_sha256: sha({ server: "docs", uri: "docs://other" }) },
      { op: "resource_list" as const },
      { connector: { id: randomUUID(), name: "docs", url: up.url, auth_kind: "none" as const } },
    ]) {
      server.next = allowFor(patch);
      const { json } = await rpc("resources/read", { uri: "docs://readme" });
      expect(json.error.message).toMatch(/could not check this request/);
    }
    expect(up.received).toEqual([]);
  });

  it("fails closed when the server cannot be reached", async () => {
    use("modern");
    server.next = () => ({ ok: false, failure: "unavailable" });
    const { status, json } = await rpc("resources/list");
    expect(status).toBe(503);
    expect(json.error.code).toBe(-32603);
  });

  it("asks for a member's connection when there is no credential", async () => {
    use("modern");
    const { json } = await rpc(
      "resources/read",
      { uri: "docs://readme" },
      { app: app({}, NO_GRANTS) },
    );
    expect(json.error.message).toMatch(/Connect your account for docs/);
  });

  it("is method not found when the server predates RS-2", async () => {
    const current = new Server();
    server = { listTools: () => current.listTools() } as unknown as Server;
    const { json } = await rpc("resources/list");
    expect(json.error.code).toBe(-32601);
  });
});
