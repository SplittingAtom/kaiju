import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { applyKeepAlive } from "./http-timeouts.js";

describe("applyKeepAlive (KOBE-1155)", () => {
  it("keeps idle connections longer than the proxy in front, and heads a second past that", () => {
    const server = createServer();
    applyKeepAlive(server, 95_000);
    expect(server.keepAliveTimeout).toBe(95_000);
    // Node's own advice: headersTimeout above keepAliveTimeout, so a reused connection's next
    // request head is never cut by the head timer first.
    expect(server.headersTimeout).toBe(96_000);
  });

  it("never lowers the head timeout below Node's default", () => {
    const server = createServer();
    const before = server.headersTimeout;
    applyKeepAlive(server, 1_000);
    expect(server.headersTimeout).toBe(before);
  });
});
