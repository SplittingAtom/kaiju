import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { classifyError, probeCollector } from "./probe.js";

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function collector(status: number) {
  const seen: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      });
      res.writeHead(status, { location: "http://elsewhere/" }).end("echo authorization=secret");
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  return { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

describe("probeCollector (KOBE-643 Test connection)", () => {
  it("sends one OTLP span with the headers and reports success", async () => {
    const { endpoint, seen } = await collector(200);
    const r = await probeCollector({ endpoint, headers: { authorization: "Bearer t" } });
    expect(r).toMatchObject({ ok: true, outcome: "ok", status: 200 });
    expect(seen[0]?.path).toBe("/v1/traces");
    expect(seen[0]?.headers.authorization).toBe("Bearer t");
    expect(seen[0]?.body).toContain("kaiju.connection_test");
  });

  it("reports refused credentials, error statuses and redirects without echoing anything", async () => {
    for (const [status, outcome] of [
      [401, "unauthorized"],
      [500, "http_status"],
      [302, "redirect"],
    ] as const) {
      const { endpoint } = await collector(status);
      const r = await probeCollector({ endpoint, headers: { authorization: "Bearer secret" } });
      expect(r).toMatchObject({ ok: false, outcome, status });
      expect(JSON.stringify(r)).not.toContain("secret");
      await new Promise<void>((resolve) => server?.close(() => resolve()));
      server = undefined;
    }
  });

  it("reports a refused connection and an address outside the allowed list", async () => {
    const { endpoint } = await collector(200);
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = undefined;
    expect((await probeCollector({ endpoint, headers: {} })).outcome).toBe("refused");
    const restricted = await probeCollector(
      {
        endpoint: "http://otel.lan:4318",
        headers: {},
        restrictTo: [{ cidr: "192.168.1.0/24", ports: [4318] }],
      },
      { resolve: () => Promise.resolve(["10.0.0.1"]) },
    );
    expect(restricted.outcome).toBe("address_not_allowed");
  });

  it("classifies DNS, TLS and timeouts by code", () => {
    expect(classifyError({ code: "ENOTFOUND" })).toBe("dns");
    expect(classifyError({ code: "CERT_HAS_EXPIRED" })).toBe("tls");
    expect(classifyError({ code: "DEPTH_ZERO_SELF_SIGNED_CERT" })).toBe("tls");
    expect(classifyError(new Error("timeout"))).toBe("timeout");
    expect(classifyError({ code: "EHOSTUNREACH" })).toBe("unreachable");
  });
});
