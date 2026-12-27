import { describe, expect, it } from "vitest";
import { waitFor } from "@kaiju/protocol/testing";
import {
  MISMATCH_REPORT_INTERVAL_MS,
  createProtocolMismatchReporter,
} from "./protocol-mismatch.js";

const ID = "11111111-1111-4111-8111-111111111111";
const KEY = "k".repeat(40);

describe("protocol mismatch reports (KOBE-1012)", () => {
  it("posts to the server's internal listener with the proxy's key, once per interval", async () => {
    let now = 0;
    const seen: { url: string; method?: string | undefined; auth: string | null }[] = [];
    const report = createProtocolMismatchReporter({
      baseUrl: "http://kaiju-server:8082",
      internalKey: KEY,
      timeoutMs: 1000,
      now: () => now,
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push({
          url: String(input),
          method: init?.method,
          auth: new Headers(init?.headers).get("authorization"),
        });
        return Response.json({ requested: true }, { status: 202 });
      }) as typeof fetch,
    });
    report(ID);
    report(ID);
    now = MISMATCH_REPORT_INTERVAL_MS - 1;
    report(ID);
    await Promise.resolve();
    expect(seen).toEqual([
      {
        url: `http://kaiju-server:8082/internal/v1/mcp/connectors/${ID}/protocol-mismatch`,
        method: "POST",
        auth: `Bearer ${KEY}`,
      },
    ]);
    now = MISMATCH_REPORT_INTERVAL_MS;
    report(ID);
    expect(seen).toHaveLength(2);
  });

  it("never throws when the server cannot be reached", async () => {
    const errors: unknown[] = [];
    const report = createProtocolMismatchReporter({
      baseUrl: "http://kaiju-server:8082",
      internalKey: KEY,
      timeoutMs: 1000,
      fetch: (() => Promise.reject(new Error("down"))) as typeof fetch,
      onError: (e) => errors.push(e),
    });
    expect(() => report(ID)).not.toThrow();
    await waitFor(() => errors.length === 1, "the reported error");
  });
});
