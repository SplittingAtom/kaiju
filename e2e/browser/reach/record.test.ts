import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  kindOfFailureText,
  kindOfRejection,
  routeOf,
  summarize,
  type FailureRecord,
} from "./record.ts";

describe("routeOf", () => {
  it("replaces ids and drops the query", () => {
    assert.equal(
      routeOf(
        "https://k.example/v1/threads/0b5c3f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b/messages?q=secret",
      ),
      "/v1/threads/:id/messages",
    );
    assert.equal(routeOf("/v1/runs/abc/events/12345"), "/v1/runs/abc/events/:n");
    assert.equal(routeOf("https://k.example/_next/static/chunks/a.js"), "/_next/static/*");
  });
});

describe("kinds", () => {
  it("tells aborts from network failures", () => {
    assert.equal(kindOfFailureText("net::ERR_ABORTED"), "aborted");
    assert.equal(kindOfFailureText("net::ERR_CONNECTION_RESET"), "network");
    assert.equal(kindOfFailureText("net::ERR_HTTP2_PROTOCOL_ERROR"), "network");
    assert.equal(kindOfRejection("TypeError", false), "network");
    assert.equal(kindOfRejection("TypeError", true), "aborted");
    assert.equal(kindOfRejection("AbortError", false), "aborted");
  });
});

describe("summarize", () => {
  it("counts per source and kind, routes without browser aborts", () => {
    const at = "2026-12-28T00:00:00.000Z";
    const records: FailureRecord[] = [
      { at, session: 0, kind: "aborted", source: "browser", method: "GET", route: "/v1/a" },
      { at, session: 0, kind: "network", source: "page-fetch", method: "GET", route: "/v1/a" },
      { at, session: 1, kind: "network", source: "page-fetch", method: "GET", route: "/v1/a" },
      { at, session: 1, kind: "5xx", source: "api", method: "GET", route: "/v1/b", status: 502 },
    ];
    const s = summarize(records);
    assert.deepEqual(s.counts, { "browser/aborted": 1, "page-fetch/network": 2, "api/5xx": 1 });
    assert.deepEqual(s.byRoute[0], ["network GET /v1/a", 2]);
    assert.equal(s.byRoute.length, 2);
  });
});
