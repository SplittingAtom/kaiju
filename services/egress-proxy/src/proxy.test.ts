import { once } from "node:events";
import type { Server } from "node:http";
import {
  connect,
  createServer,
  type AddressInfo,
  type Server as NetServer,
  type Socket,
} from "node:net";
import {
  generateSessionKeyPair,
  signSessionToken,
  signSiteEgressToken,
} from "@kaiju/session-token";
import { InMemorySpanExporter, initTelemetry, metrics } from "@kaiju/telemetry";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withTestLoopback } from "@kaiju/address-policy/testing";
import { AddressPolicy } from "./address-policy.js";
import type { EgressDecision } from "./allowlist.js";
import { egressTokenVerifier, siteTokenVerifier } from "./auth.js";
import type { BlockedAttempt } from "./blocked-reporter.js";
import type { ConnectionRecord } from "./connection-audit.js";
import { BandwidthLimiter, ConnectionLimits } from "./limits.js";
import { PreAuthGate } from "./preauth-gate.js";
import {
  createEgressProxy,
  parseConnectTarget,
  sniMatches,
  tcpConnect,
  type ProxyDeps,
} from "./proxy.js";
import { TunnelRegistry } from "./tunnel-registry.js";
import { captureClientHello } from "./testing/client-hello.js";

const PAIR = generateSessionKeyPair();
const KEY = PAIR.signing;
const PUB = PAIR.verify;
const TEAM = "0b5e8f1c-2d3a-4b5c-8d9e-0f1a2b3c4d5e";
const USER = "2d7a0b3e-4f5c-4d7e-8fa0-2b3c4d5e6f70";
const SANDBOX = "4f9c2d5a-6b7e-4f90-8bc2-4d5e6f708192";
const THREAD = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

function token(
  aud: "kobe.egress-proxy" | "kobe.mcp-proxy" = "kobe.egress-proxy",
  key = KEY,
  ttlSeconds = 900,
): string {
  const now = Math.floor(Date.now() / 1000);
  return signSessionToken(
    {
      iss: "kobe-server",
      aud,
      sub: SANDBOX,
      team_id: TEAM,
      user_id: USER,
      iat: now,
      exp: now + ttlSeconds,
      jti: "j".repeat(20),
    },
    key,
  );
}
const basic = (user: string, t: string) =>
  `Basic ${Buffer.from(`${user}:${t}`).toString("base64")}`;

/** Upstream stand-in: records what it receives and echoes it back. */
let upstream: NetServer;
let upstreamPort = 0;
let received: Buffer[] = [];
beforeAll(async () => {
  upstream = createServer((s) => {
    s.on("data", (c: Buffer) => {
      received.push(c);
      s.write(c);
    });
    s.on("error", () => undefined);
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  upstreamPort = (upstream.address() as AddressInfo).port;
});
afterAll(() => upstream.close());

let hello: Buffer;
let helloOther: Buffer;
beforeAll(async () => {
  hello = await captureClientHello("allowed.example.com");
  helloOther = await captureClientHello("evil.example.net");
});

const ENABLED = new Set([
  "allowed.example.com",
  "internal.example.com",
  "mixed.example.com",
  "rebind.example.com",
]);
const CEILING = new Set([...ENABLED, "pypi.org"]);
const DNS: Record<string, string[]> = {
  "allowed.example.com": ["127.0.0.1"],
  "internal.example.com": ["10.43.0.10"],
  "mixed.example.com": ["127.0.0.1", "169.254.169.254"],
  "pypi.org": ["127.0.0.1"],
};

let proxy: Server;
let proxyPort = 0;
let audit: ConnectionRecord[];
let blocked: BlockedAttempt[];
let deps: ProxyDeps;
let resolveCalls: string[];
let connectCalls: string[];

async function start(overrides: Partial<ProxyDeps> = {}): Promise<void> {
  if (proxy?.listening) {
    proxy.closeAllConnections();
    proxy.close();
  }
  audit = [];
  blocked = [];
  received = [];
  resolveCalls = [];
  connectCalls = [];
  let rebinds = 0;
  deps = {
    verify: egressTokenVerifier(PUB),
    policy: {
      decide: async (_team, host): Promise<EgressDecision> =>
        ENABLED.has(host)
          ? { allowed: true, pattern: host }
          : { allowed: false, reason: CEILING.has(host) ? "not_enabled" : "not_in_ceiling" },
      decideSite: async (host): Promise<EgressDecision> =>
        CEILING.has(host)
          ? { allowed: true, pattern: host }
          : { allowed: false, reason: "not_in_ceiling" },
      isActiveMember: async () => true,
    },
    verifySite: siteTokenVerifier(PUB),
    resolve: async (host) => {
      resolveCalls.push(host);
      // A rebinding name: public (here: the test upstream) first, internal afterwards.
      if (host === "rebind.example.com") return rebinds++ === 0 ? ["127.0.0.1"] : ["10.0.0.1"];
      const found = DNS[host];
      if (!found) throw new Error("NXDOMAIN");
      return found;
    },
    // 127.0.0.1 stands in for "the internet" here: loopback is never allowed by a policy
    // (KOBE-694), so the test adds it.
    addresses: withTestLoopback(),
    connections: new ConnectionLimits({ perSandbox: 2, total: 100 }),
    bandwidth: new BandwidthLimiter(0),
    audit: { record: (r) => void audit.push(r) },
    blocked: { report: (a) => void blocked.push(a) },
    logger: pino({ level: "silent" }),
    settings: {
      allowedPorts: [443],
      idleTimeoutMs: 5_000,
      handshakeTimeoutMs: 1_000,
      preAuthTimeoutMs: 1_000,
      connectTimeoutMs: 1_000,
      maxTunnelMs: 60_000,
    },
    connectUpstream: (address, port, timeoutMs) => {
      connectCalls.push(`${address}:${port}`);
      return tcpConnect(address, port === 443 ? upstreamPort : port, timeoutMs);
    },
    ...overrides,
  };
  proxy = createEgressProxy(deps);
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  proxyPort = (proxy.address() as AddressInfo).port;
}
beforeEach(() => start());
afterEach(async () => {
  proxy.closeAllConnections();
  proxy.close();
});

interface Opened {
  readonly socket: Socket;
  readonly head: string;
}

/** Sends a CONNECT and resolves with the response head (socket left open for the tunnel). */
async function openConnect(target: string, auth?: string): Promise<Opened> {
  const socket = connect(proxyPort, "127.0.0.1");
  await once(socket, "connect");
  socket.write(
    `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ""}\r\n`,
  );
  let buf = "";
  while (!buf.includes("\r\n\r\n")) {
    const [chunk] = (await Promise.race([
      once(socket, "data"),
      once(socket, "close").then(() => [Buffer.alloc(0)]),
    ])) as [Buffer];
    if (chunk.length === 0) break;
    buf += chunk.toString("latin1");
  }
  return { socket, head: buf };
}

const auth = () => basic("kaiju", token());
const status = (head: string) => head.split("\r\n")[0];
const settle = () => new Promise((r) => setTimeout(r, 50));

async function readExactly(socket: Socket, n: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  while (size < n) {
    const [c] = (await once(socket, "data")) as [Buffer];
    chunks.push(c);
    size += c.length;
  }
  return Buffer.concat(chunks);
}

describe("authentication", () => {
  it("asks for credentials (407) without a token, a wrong-audience token or a forged one", async () => {
    for (const credentials of [
      undefined,
      `Bearer ${token("kobe.mcp-proxy")}`,
      `Bearer ${token("kobe.egress-proxy", generateSessionKeyPair().signing)}`,
    ]) {
      const { head } = await openConnect("allowed.example.com:443", credentials);
      expect(status(head)).toBe("HTTP/1.1 407 Proxy Authentication Required");
      expect(head).toContain('Proxy-Authenticate: Basic realm="kaiju-egress"');
    }
    expect(audit).toEqual([]);
    expect(resolveCalls).toEqual([]);
  });

  it("refuses a user who is no longer an active member of the token's team", async () => {
    await start({ policy: { ...deps.policy, isActiveMember: async () => false } });
    const { head } = await openConnect("allowed.example.com:443", auth());
    expect(status(head)).toMatch(/^HTTP\/1.1 403 .*not an active team member/);
    expect(connectCalls).toEqual([]);
    expect(audit).toMatchObject([{ outcome: "blocked", reason: "inactive_member" }]);
  });
});

describe("default deny", () => {
  it("blocks a domain the team has not enabled (403, request access offered) and records it", async () => {
    const denied = { outcome: "denied", reason: "not_enabled" };
    const before = await metrics.value("kaiju_egress_requests_total", denied);
    const { head } = await openConnect("pypi.org:443", basic(THREAD, token()));
    // KOBE-854: counted by outcome and reason, never the host.
    expect(await metrics.value("kaiju_egress_requests_total", denied)).toBe(before + 1);
    expect(await metrics.text()).not.toContain("pypi.org");
    expect(status(head)).toBe(
      "HTTP/1.1 403 Kaiju egress blocked: pypi.org is not enabled for this team",
    );
    expect(head).toContain("Request access");
    expect(audit).toMatchObject([
      { domain: "pypi.org", outcome: "blocked", reason: "not_enabled", teamId: TEAM },
    ]);
    expect(blocked).toEqual([
      {
        teamId: TEAM,
        userId: USER,
        sandboxId: SANDBOX,
        domain: "pypi.org",
        port: 443,
        reason: "not_enabled",
        requestAccess: true,
        threadHint: THREAD,
      },
    ]);
    expect(resolveCalls).toEqual([]);
  });

  it("blocks a domain outside the site ceiling and offers request access to site admins (EA1)", async () => {
    const { head } = await openConnect("example.org:443", auth());
    expect(status(head)).toMatch(
      /403 Kaiju egress blocked: example.org is not allowed on this site/,
    );
    expect(blocked[0]).toMatchObject({ reason: "not_in_ceiling", requestAccess: true });
  });

  it("refuses IP literals, other ports and junk targets before any lookup", async () => {
    for (const [target, reason] of [
      ["127.0.0.1:443", "invalid_target"],
      ["[::1]:443", "invalid_target"],
      ["allowed.example.com:22", "port_not_allowed"],
      ["allowed.example.com", "invalid_target"],
    ] as const) {
      const { head } = await openConnect(target, auth());
      expect(status(head), target).toMatch(/^HTTP\/1.1 403 /);
      expect(audit.at(-1)?.reason, target).toBe(reason);
    }
    expect(resolveCalls).toEqual([]);
    expect(connectCalls).toEqual([]);
  });

  it("refuses plain-HTTP proxy requests (HTTPS only)", async () => {
    const socket = connect(proxyPort, "127.0.0.1");
    socket.write(
      `GET http://allowed.example.com/ HTTP/1.1\r\nHost: allowed.example.com\r\nProxy-Authorization: ${auth()}\r\n\r\n`,
    );
    const [data] = (await once(socket, "data")) as [Buffer];
    expect(data.toString().split("\r\n")[0]).toBe(
      "HTTP/1.1 403 Kaiju egress blocked: plain HTTP is not allowed",
    );
    socket.destroy();
    expect(connectCalls).toEqual([]);
  });

  it("fails closed (503) when the allowlist cannot be read", async () => {
    await start({
      policy: { ...deps.policy, decide: async () => Promise.reject(new Error("db down")) },
    });
    const { head } = await openConnect("allowed.example.com:443", auth());
    expect(status(head)).toMatch(/^HTTP\/1.1 503 /);
    expect(audit).toMatchObject([{ outcome: "failed", reason: "policy_unavailable" }]);
  });
});

describe("internal addresses (SSRF, DNS rebinding)", () => {
  it("refuses an allowed name that resolves to a private address", async () => {
    const { head } = await openConnect("internal.example.com:443", auth());
    expect(status(head)).toMatch(
      /403 Kaiju egress blocked: internal.example.com resolves to an internal address/,
    );
    expect(connectCalls).toEqual([]);
    expect(blocked[0]).toMatchObject({
      reason: "forbidden_address",
      domain: "internal.example.com",
      // EA4: a site admin can mark the host's pattern internal.
      requestAccess: true,
    });
  });

  it("refuses a name when any of its addresses is internal (metadata endpoint among them)", async () => {
    const { head } = await openConnect("mixed.example.com:443", auth());
    expect(status(head)).toMatch(/^HTTP\/1.1 403 /);
    expect(connectCalls).toEqual([]);
  });

  it("resolves once and connects to the address it checked, so rebinding gains nothing", async () => {
    const { socket, head } = await openConnect("rebind.example.com:443", auth());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    expect(resolveCalls).toEqual(["rebind.example.com"]);
    expect(connectCalls).toEqual(["127.0.0.1:443"]);
    socket.destroy();
  });

  it("reports names that do not resolve as a failure (502)", async () => {
    ENABLED.add("nxdomain.example.com");
    try {
      const { head } = await openConnect("nxdomain.example.com:443", auth());
      expect(status(head)).toMatch(/^HTTP\/1.1 502 /);
      expect(audit.at(-1)).toMatchObject({ outcome: "failed", reason: "dns_failure" });
    } finally {
      ENABLED.delete("nxdomain.example.com");
    }
  });
});

describe("internal patterns and internal targets (EA4, KOBE-603)", () => {
  // Documentation ranges stand in for the cluster ingress (IPv4 and IPv6 ULA).
  const TARGETS = ["192.0.2.10/32", "fd12:3456::/48"];
  let internalPatterns: Set<string>;
  let dns: Record<string, string[]>;

  async function startInternal(addresses = new AddressPolicy({ internalTargets: TARGETS })) {
    internalPatterns = new Set(["*.apps.example.test", "allowed.example.com"]);
    dns = {
      "loan.apps.example.test": ["192.0.2.10"],
      "allowed.example.com": ["192.0.2.10"],
      "plain.example.com": ["192.0.2.10"],
    };
    const decide = async (_team: string, host: string): Promise<EgressDecision> => {
      const pattern = host.endsWith(".apps.example.test") ? "*.apps.example.test" : host;
      if (!["*.apps.example.test", "allowed.example.com", "plain.example.com"].includes(pattern))
        return { allowed: false, reason: "not_in_ceiling" };
      return internalPatterns.has(pattern)
        ? { allowed: true, pattern, internal: true }
        : { allowed: true, pattern };
    };
    await start({
      policy: { ...deps.policy, decide, decideSite: (host) => decide("", host) },
      addresses,
      resolve: async (host) => {
        resolveCalls.push(host);
        const found = dns[host];
        if (!found) throw new Error("NXDOMAIN");
        return found;
      },
      // Every checked address is played by the local upstream; the call records which one.
      connectUpstream: (address, port, timeoutMs) => {
        connectCalls.push(`${address}:${port}`);
        return tcpConnect("127.0.0.1", upstreamPort, timeoutMs);
      },
    });
  }

  it("connects a host of an internal pattern that resolves to an internal target", async () => {
    await startInternal();
    const { socket, head } = await openConnect("loan.apps.example.test:443", auth());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    expect(resolveCalls).toEqual(["loan.apps.example.test"]);
    expect(connectCalls).toEqual(["192.0.2.10:443"]);
    expect(blocked).toEqual([]);
    socket.destroy();
  });

  it("refuses the same address for a host whose pattern is not internal (request access offered)", async () => {
    await startInternal();
    const { head } = await openConnect("plain.example.com:443", basic(THREAD, token()));
    expect(status(head)).toMatch(
      /403 Kaiju egress blocked: plain.example.com resolves to an internal/,
    );
    expect(head).toContain("Request access");
    expect(connectCalls).toEqual([]);
    expect(blocked).toEqual([
      {
        teamId: TEAM,
        userId: USER,
        sandboxId: SANDBOX,
        domain: "plain.example.com",
        port: 443,
        reason: "forbidden_address",
        requestAccess: true,
        threadHint: THREAD,
      },
    ]);
  });

  it("accepts mixed global and internal-target addresses for an internal pattern only", async () => {
    await startInternal();
    dns["loan.apps.example.test"] = ["1.1.1.1", "192.0.2.10"];
    dns["plain.example.com"] = ["1.1.1.1", "192.0.2.10"];
    const ok = await openConnect("loan.apps.example.test:443", auth());
    expect(status(ok.head)).toBe("HTTP/1.1 200 Connection Established");
    expect(connectCalls).toEqual(["1.1.1.1:443"]);
    ok.socket.destroy();
    connectCalls.length = 0;
    const refused = await openConnect("plain.example.com:443", auth());
    expect(status(refused.head)).toMatch(/^HTTP\/1.1 403 /);
    expect(connectCalls).toEqual([]);
  });

  it("refuses an internal pattern's host when any address is outside the targets", async () => {
    await startInternal();
    for (const addresses of [
      ["192.0.2.10", "10.0.0.1"],
      ["192.0.2.11"],
      ["172.16.5.4"],
      ["fd12:3457::1"],
      ["192.0.2.10", "fc00::1"],
    ]) {
      dns["loan.apps.example.test"] = addresses;
      const { head } = await openConnect("loan.apps.example.test:443", auth());
      expect(status(head), addresses.join()).toMatch(/^HTTP\/1.1 403 .*internal address/);
      expect(audit.at(-1)).toMatchObject({ outcome: "blocked", reason: "forbidden_address" });
    }
    expect(connectCalls).toEqual([]);
  });

  it("reaches IPv6 internal targets for an internal pattern", async () => {
    await startInternal();
    dns["loan.apps.example.test"] = ["fd12:3456::10"];
    const { socket, head } = await openConnect("loan.apps.example.test:443", auth());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    expect(connectCalls).toEqual(["fd12:3456::10:443"]);
    socket.destroy();
  });

  it("refuses metadata, loopback and link-local always, even when the targets cover them", async () => {
    await startInternal(
      new AddressPolicy({
        internalTargets: ["192.0.2.0/24", "127.0.0.0/8", "169.254.0.0/16", "fe80::/10", "::/0"],
      }),
    );
    for (const address of [
      "169.254.169.254",
      "127.0.0.1",
      "fe80::1",
      "::1",
      "fd00:ec2::254",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
    ]) {
      dns["loan.apps.example.test"] = ["192.0.2.10", address];
      const { head } = await openConnect("loan.apps.example.test:443", auth());
      expect(status(head), address).toMatch(/^HTTP\/1.1 403 .*internal address/);
    }
    expect(connectCalls).toEqual([]);
  });

  it("checks once and connects to the checked address (no second lookup)", async () => {
    await startInternal();
    const { socket, head } = await openConnect("loan.apps.example.test:443", auth());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    expect(resolveCalls).toEqual(["loan.apps.example.test"]);
    expect(connectCalls).toEqual(["192.0.2.10:443"]);
    socket.destroy();
  });

  it("closes an open tunnel to an internal target once its pattern is no longer internal", async () => {
    await startInternal();
    const tunnels = new TunnelRegistry(deps.policy, deps.logger);
    await start({ ...deps, tunnels });
    const opened = await openConnect("allowed.example.com:443", auth());
    expect(status(opened.head)).toBe("HTTP/1.1 200 Connection Established");
    opened.socket.write(hello);
    await readExactly(opened.socket, hello.length);
    expect(await tunnels.recheck({ kind: "ceiling" })).toBe(0);
    internalPatterns.delete("allowed.example.com");
    expect(await tunnels.recheck({ kind: "ceiling" })).toBe(1);
    await once(opened.socket, "close");
    await settle();
  });

  it("keeps a tunnel to a global address open when the pattern stops being internal", async () => {
    await startInternal();
    dns["allowed.example.com"] = ["1.1.1.1"];
    const tunnels = new TunnelRegistry(deps.policy, deps.logger);
    await start({ ...deps, tunnels });
    const opened = await openConnect("allowed.example.com:443", auth());
    expect(status(opened.head)).toBe("HTTP/1.1 200 Connection Established");
    opened.socket.write(hello);
    await readExactly(opened.socket, hello.length);
    internalPatterns.delete("allowed.example.com");
    expect(await tunnels.recheck({ kind: "ceiling" })).toBe(0);
    opened.socket.end();
    await once(opened.socket, "close");
    await settle();
  });
});

describe("allowed tunnels", () => {
  it("relays an enabled domain's TLS bytes untouched and logs bytes per connection", async () => {
    const allowed = await metrics.value("kaiju_egress_requests_total", { outcome: "allowed" });
    const { socket, head } = await openConnect("allowed.example.com:443", auth());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    socket.write(hello);
    const echoed = await readExactly(socket, hello.length);
    expect(echoed.equals(hello)).toBe(true);
    expect(Buffer.concat(received).equals(hello)).toBe(true);
    socket.end();
    await once(socket, "close");
    await settle();
    expect(audit).toMatchObject([
      {
        domain: "allowed.example.com",
        port: 443,
        outcome: "allowed",
        bytesUp: hello.length,
        bytesDown: hello.length,
      },
    ]);
    expect(await metrics.value("kaiju_egress_requests_total", { outcome: "allowed" })).toBe(
      allowed + 1,
    );
  });

  it("cuts the tunnel when the TLS server name differs from the CONNECT host", async () => {
    const { socket, head } = await openConnect("allowed.example.com:443", auth());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    socket.write(helloOther);
    await once(socket, "close");
    await settle();
    expect(received).toEqual([]);
    expect(audit).toMatchObject([{ outcome: "blocked", reason: "sni_mismatch" }]);
  });

  it("cuts tunnels without SNI and tunnels carrying another protocol", async () => {
    const noSni = await captureClientHello(undefined);
    for (const first of [
      noSni,
      Buffer.from("GET / HTTP/1.1\r\nHost: allowed.example.com\r\n\r\n"),
    ]) {
      const { socket } = await openConnect("allowed.example.com:443", auth());
      socket.write(first);
      await once(socket, "close");
    }
    await settle();
    expect(received).toEqual([]);
    expect(audit.map((a) => a.reason)).toEqual(["sni_mismatch", "sni_mismatch"]);
  });

  it("cuts a tunnel whose client never sends a ClientHello", async () => {
    const { socket } = await openConnect("allowed.example.com:443", auth());
    await once(socket, "close");
    expect(received).toEqual([]);
  });
});

describe("revocation of open tunnels", () => {
  async function openTunnel(credentials = auth()) {
    const opened = await openConnect("allowed.example.com:443", credentials);
    expect(status(opened.head)).toBe("HTTP/1.1 200 Connection Established");
    opened.socket.write(hello);
    await readExactly(opened.socket, hello.length);
    return opened.socket;
  }

  it("closes a tunnel when its domain is disabled (change hint re-check)", async () => {
    const tunnels = new TunnelRegistry(deps.policy, deps.logger);
    await start({ tunnels });
    const socket = await openTunnel();
    expect(tunnels.size).toBe(1);
    ENABLED.delete("allowed.example.com");
    try {
      expect(await tunnels.recheck({ kind: "team", teamId: "another-team" })).toBe(0);
      expect(await tunnels.recheck({ kind: "team", teamId: TEAM })).toBe(1);
      await once(socket, "close");
    } finally {
      ENABLED.add("allowed.example.com");
    }
    await settle();
    expect(tunnels.size).toBe(0);
  });

  it("re-checks a site job's tunnel against the ceiling alone (KOBE-343)", async () => {
    const member = vi.fn(async () => false);
    const policy = { ...deps.policy, isActiveMember: member };
    const tunnels = new TunnelRegistry(policy, deps.logger);
    await start({ tunnels, policy });
    const socket = await openTunnel(`Bearer ${signSiteEgressToken("skill-mirror", KEY)}`);
    expect(await tunnels.recheck({ kind: "user", userId: USER })).toBe(0);
    expect(await tunnels.recheck({ kind: "all" })).toBe(0);
    expect(member).not.toHaveBeenCalled();
    CEILING.delete("allowed.example.com");
    try {
      expect(await tunnels.recheck({ kind: "ceiling" })).toBe(1);
      await once(socket, "close");
    } finally {
      CEILING.add("allowed.example.com");
    }
  });

  it("closes a tunnel when its user is removed or deactivated", async () => {
    let member = true;
    const policy = { ...deps.policy, isActiveMember: async () => member };
    const tunnels = new TunnelRegistry(policy, deps.logger);
    await start({ tunnels, policy });
    const socket = await openTunnel();
    member = false;
    expect(await tunnels.recheck({ kind: "user", userId: USER })).toBe(1);
    await once(socket, "close");
  });

  it("closes a tunnel when the token that opened it expires, and at the maximum age", async () => {
    const tunnels = new TunnelRegistry(deps.policy, deps.logger);
    await start({ tunnels });
    const short = await openTunnel(basic("kaiju", token("kobe.egress-proxy", KEY, 2)));
    const t0 = Date.now();
    await once(short, "close");
    expect(Date.now() - t0).toBeLessThan(3_500);
    await start({ tunnels, settings: { ...deps.settings, maxTunnelMs: 300 } });
    const aged = await openTunnel();
    await once(aged, "close");
  });
});

describe("pre-authentication limits", () => {
  it("caps unauthenticated sockets per source; authenticated tunnels are not counted", async () => {
    await start({ preauth: new PreAuthGate({ perSource: 3, total: 100 }) });
    const tunnel = await openConnect("allowed.example.com:443", auth());
    expect(status(tunnel.head)).toBe("HTTP/1.1 200 Connection Established");
    const idle: Socket[] = [];
    for (let i = 0; i < 3; i++) {
      const s = connect(proxyPort, "127.0.0.1");
      await once(s, "connect");
      idle.push(s);
    }
    const extra = connect(proxyPort, "127.0.0.1");
    extra.on("error", () => undefined);
    await once(extra, "close");
    // The open tunnel still works.
    tunnel.socket.write(hello);
    expect((await readExactly(tunnel.socket, hello.length)).equals(hello)).toBe(true);
    for (const s of idle) s.destroy();
    await settle();
    const after = await openConnect("allowed.example.com:443", auth());
    expect(status(after.head)).toBe("HTTP/1.1 200 Connection Established");
    tunnel.socket.destroy();
    after.socket.destroy();
  });
});

describe("robustness", () => {
  it("survives an upstream that resets while the client is still sending its ClientHello", async () => {
    const flaky = createServer((s) => s.destroy());
    flaky.listen(0, "127.0.0.1");
    await once(flaky, "listening");
    const port = (flaky.address() as AddressInfo).port;
    await start({ connectUpstream: (address, _p, t) => tcpConnect(address, port, t) });
    const { socket, head } = await openConnect("allowed.example.com:443", auth());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    await settle();
    socket.write(hello);
    await once(socket, "close");
    flaky.close();
    // The proxy still serves.
    expect((await fetch(`http://127.0.0.1:${proxyPort}/healthz`)).status).toBe(200);
  });

  it("drops a client that stalls before sending its request head", async () => {
    await start({ settings: { ...deps.settings, preAuthTimeoutMs: 200 } });
    const socket = connect(proxyPort, "127.0.0.1");
    await once(socket, "connect");
    socket.write("CONNECT allowed.example.com:443 HTTP/1.1\r\n");
    const answer: Buffer[] = [];
    socket.on("data", (c: Buffer) => answer.push(c));
    const t0 = Date.now();
    await once(socket, "close");
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(Buffer.concat(answer).toString()).toMatch(/^HTTP\/1.1 408 /);
  });
});

describe("limits", () => {
  it("caps concurrent tunnels per sandbox (429) and frees the slot when one closes", async () => {
    const a = await openConnect("allowed.example.com:443", auth());
    const b = await openConnect("allowed.example.com:443", auth());
    const c = await openConnect("allowed.example.com:443", auth());
    expect([a, b, c].map((o) => status(o.head))).toEqual([
      "HTTP/1.1 200 Connection Established",
      "HTTP/1.1 200 Connection Established",
      "HTTP/1.1 429 Kaiju egress: too many connections",
    ]);
    a.socket.write(hello);
    await readExactly(a.socket, hello.length);
    a.socket.destroy();
    await settle();
    const d = await openConnect("allowed.example.com:443", auth());
    expect(status(d.head)).toBe("HTTP/1.1 200 Connection Established");
    b.socket.destroy();
    d.socket.destroy();
  });

  it("closes idle tunnels", async () => {
    await start({ settings: { ...deps.settings, idleTimeoutMs: 200 } });
    const { socket } = await openConnect("allowed.example.com:443", auth());
    socket.write(hello);
    await readExactly(socket, hello.length);
    const t0 = Date.now();
    await once(socket, "close");
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it("throttles a sandbox to its bandwidth", async () => {
    await start({ bandwidth: new BandwidthLimiter(40_000) });
    const { socket } = await openConnect("allowed.example.com:443", auth());
    socket.write(hello);
    await readExactly(socket, hello.length);
    const t0 = Date.now();
    for (let i = 0; i < 6; i++) {
      const payload = Buffer.alloc(10_000, i);
      socket.write(payload);
      await readExactly(socket, payload.length);
    }
    // 120 KB (both directions) through a 40 KB/s bucket with a one-second burst: about 2 s.
    expect(Date.now() - t0).toBeGreaterThan(1_000);
    socket.destroy();
  }, 15_000);
});

describe("health", () => {
  it("serves /healthz and /readyz", async () => {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/healthz`);
    expect(await res.json()).toEqual({ status: "ok", service: "egress-proxy" });
    expect((await fetch(`http://127.0.0.1:${proxyPort}/readyz`)).status).toBe(200);
  });
});

describe("sniMatches", () => {
  it("compares a lowercased literal with one trailing dot removed, nothing else", () => {
    expect(sniMatches("Allowed.Example.COM", "allowed.example.com")).toBe(true);
    expect(sniMatches("allowed.example.com.", "allowed.example.com")).toBe(true);
    expect(sniMatches("allowed.example.com..", "allowed.example.com")).toBe(false);
    expect(sniMatches("allowed%2eexample.com", "allowed.example.com")).toBe(false);
    expect(sniMatches("bücher.example", "xn--bcher-kva.example")).toBe(false);
    expect(sniMatches(undefined, "allowed.example.com")).toBe(false);
  });
});

describe("parseConnectTarget", () => {
  it("parses host:port and bracketed IPv6, and rejects junk", () => {
    expect(parseConnectTarget("pypi.org:443")).toEqual({ host: "pypi.org", port: 443 });
    expect(parseConnectTarget("[::1]:443")).toEqual({ host: "::1", port: 443 });
    for (const bad of [
      "pypi.org",
      ":443",
      "pypi.org:0",
      "pypi.org:99999",
      "pypi.org:44a",
      undefined,
    ]) {
      expect(parseConnectTarget(bad), String(bad)).toBeUndefined();
    }
  });
});

vi.setConfig({ testTimeout: 10_000 });

describe("tracing (KOBE-10)", () => {
  it("records a metadata-only span per connection", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = initTelemetry(
      {
        enabled: true,
        endpoint: "http://x:4318",
        headers: {},
        captureContent: false,
        serviceName: "t",
      },
      { exporter },
    );
    try {
      await openConnect("pypi.org:443", basic(THREAD, token()));
      const span = exporter.getFinishedSpans().find((s) => s.name === "egress.connection");
      expect(span?.attributes).toMatchObject({
        "kaiju.team_id": TEAM,
        "kaiju.sandbox_id": SANDBOX,
        "server.address": "pypi.org",
        "server.port": 443,
        "kaiju.outcome": "blocked",
        "kaiju.reason": "not_enabled",
        "http.route": "CONNECT",
      });
      expect(span?.attributes["kaiju.setup_ms"]).toBeUndefined();
      expect(JSON.stringify(span?.attributes)).not.toMatch(/authorization|token/i);
    } finally {
      await telemetry.shutdown();
    }
  });
});

describe("tracing (KOBE-525)", () => {
  it("records the tunnel's set-up time (CONNECT → Connection Established) on an allowed tunnel", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = initTelemetry(
      {
        enabled: true,
        endpoint: "http://x:4318",
        headers: {},
        captureContent: false,
        serviceName: "t",
      },
      { exporter },
    );
    try {
      const site = `Bearer ${signSiteEgressToken("skill-mirror", KEY)}`;
      const { socket } = await openConnect("pypi.org:443", site);
      const sni = await captureClientHello("pypi.org");
      socket.write(sni);
      await readExactly(socket, sni.length);
      socket.end();
      await once(socket, "close");
      await settle();
      const span = exporter.getFinishedSpans().find((s) => s.name === "egress.connection");
      expect(span?.attributes).toMatchObject({
        "kaiju.outcome": "allowed",
        "http.route": "CONNECT",
      });
      expect(span?.attributes["kaiju.setup_ms"]).toEqual(expect.any(Number));
    } finally {
      await telemetry.shutdown();
    }
  });
});

describe("site jobs (KOBE-343)", () => {
  const site = () => `Bearer ${signSiteEgressToken("skill-mirror", KEY)}`;

  it("relays a ceiling host no team enabled, with no membership check, audit row or run report", async () => {
    const member = vi.fn(async () => false);
    await start({ policy: { ...deps.policy, isActiveMember: member } });
    const { socket, head } = await openConnect("pypi.org:443", site());
    expect(status(head)).toBe("HTTP/1.1 200 Connection Established");
    const sni = await captureClientHello("pypi.org");
    socket.write(sni);
    const echoed = await readExactly(socket, sni.length);
    expect(echoed.equals(sni)).toBe(true);
    socket.end();
    await once(socket, "close");
    await settle();
    expect(member).not.toHaveBeenCalled();
    // Audited as the site job (host, outcome, bytes), never with a team, user or token.
    expect(audit).toEqual([
      expect.objectContaining({
        site: "skill-mirror",
        domain: "pypi.org",
        port: 443,
        outcome: "allowed",
        teamId: "",
        bytesUp: sni.length,
      }),
    ]);
    expect(JSON.stringify(audit)).not.toContain("Bearer");
    expect(blocked).toEqual([]);
  });

  it("refuses a host outside the ceiling and reports no run", async () => {
    const { head } = await openConnect("evil.example.net:443", site());
    expect(status(head)).toMatch(/^HTTP\/1.1 403 .*not allowed on this site/);
    expect(connectCalls).toEqual([]);
    expect(blocked).toEqual([]);
    expect(audit).toMatchObject([
      {
        site: "skill-mirror",
        domain: "evil.example.net",
        outcome: "blocked",
        reason: "not_in_ceiling",
      },
    ]);
  });

  it("is refused without the site verifier, and on plain HTTP", async () => {
    await start({ verifySite: undefined } as unknown as Partial<ProxyDeps>);
    const { head } = await openConnect("pypi.org:443", site());
    expect(status(head)).toBe("HTTP/1.1 407 Proxy Authentication Required");
    await start();
    const plain = connect(proxyPort, "127.0.0.1");
    await once(plain, "connect");
    plain.write(
      `GET http://pypi.org/ HTTP/1.1\r\nHost: pypi.org\r\nProxy-Authorization: ${site()}\r\n\r\n`,
    );
    const [chunk] = (await once(plain, "data")) as [Buffer];
    expect(chunk.toString("latin1")).toMatch(/^HTTP\/1.1 (407|403)/);
    plain.destroy();
  });
});
