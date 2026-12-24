import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// KOBE-1063: the web's ext-apps host bridge (apps/web, test-only peers) and this proxy pinned
// different MCP SDK versions, so the interop test exercised an SDK Kaiju does not ship. Bump the
// SDK packages in apps/web and services/mcp-proxy together, in one PR.
const lockfile = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");

describe("MCP SDK", () => {
  it.each(["client", "core", "server"])("@modelcontextprotocol/%s has one version", (name) => {
    const versions = new Set(
      [
        ...lockfile.matchAll(
          new RegExp(`^ {2}'@modelcontextprotocol/${name}@(\\d[^'(]*)[^']*':$`, "gm"),
        ),
      ].map((m) => m[1]),
    );
    expect([...versions]).toHaveLength(1);
  });
});
