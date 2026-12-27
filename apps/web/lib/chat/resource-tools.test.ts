import { describe, expect, it } from "vitest";
import {
  formatResourceBytes,
  isResourceTool,
  listingOutcome,
  readFingerprint,
  readOutcome,
  resourceArgs,
  resourceCardTitle,
  resourceDisplayName,
  resourceIndex,
  type IndexedPart,
} from "./resource-tools";

/** What Pi 1.10's `read_mcp_resource` returns (pi-mcp `limitMcpContent`, `toMcpModelContent`). */
const TRUNCATED = [
  "Warning: truncated output (original token count: 79360)",
  "Total output lines: 4100",
  "",
  "head…296960 chars truncated…tail",
  "",
  "[Full output: /tmp/pi-mcp-abc.txt (read it with offset/limit)]",
].join("\n");
const BINARY =
  "[Binary resource docs://a/report.zip (application/zip, 1.5MB) saved to /tmp/pi-x.zip]";

describe("resource tool names (KOBE-1123, CR-4)", () => {
  it("knows Pi's three resource tools and nothing else", () => {
    expect(isResourceTool("read_mcp_resource")).toBe(true);
    expect(isResourceTool("list_mcp_resources")).toBe(true);
    expect(isResourceTool("list_mcp_resource_templates")).toBe(true);
    expect(isResourceTool("mcp__docs__read")).toBe(false);
    expect(isResourceTool("read")).toBe(false);
  });

  it("reads only string arguments, trimmed", () => {
    expect(resourceArgs({ server: " docs ", uri: "docs://a", cursor: 3 })).toEqual({
      server: "docs",
      uri: "docs://a",
    });
    expect(resourceArgs(null)).toEqual({});
    expect(resourceArgs({ server: "" })).toEqual({});
  });
});

describe("card titles (CR-8)", () => {
  it("names the read and the connector, not Pi's tool name", () => {
    expect(
      resourceCardTitle("read_mcp_resource", { server: "docs", uri: "docs://a/readme.md" }),
    ).toEqual({ verb: "Read", object: "readme.md", connector: "docs" });
    expect(
      resourceCardTitle("read_mcp_resource", { server: "docs", uri: "docs://a/r" }, "Readme"),
    ).toEqual({ verb: "Read", object: "Readme", connector: "docs" });
    expect(resourceCardTitle("list_mcp_resources", { server: "docs" })).toEqual({
      verb: "Listed resources",
      connector: "docs",
    });
    expect(resourceCardTitle("list_mcp_resources", {})).toEqual({
      verb: "Listed resources",
      connector: null,
    });
    expect(resourceCardTitle("list_mcp_resource_templates", { server: "docs" })).toEqual({
      verb: "Listed resource templates",
      connector: "docs",
    });
  });

  it("names a resource by its title, its name, else the URI's last segment", () => {
    expect(resourceDisplayName("docs://a/b/Q3%20plan.md")).toBe("Q3 plan.md");
    expect(resourceDisplayName("docs://a/b/")).toBe("b");
    expect(resourceDisplayName("urn:isbn:123")).toBe("urn:isbn:123");
    expect(resourceDisplayName("docs://a/%E0%A4%A")).toBe("%E0%A4%A");
    expect(resourceDisplayName("docs://a/x", { name: "x", title: "Title" })).toBe("Title");
    expect(resourceDisplayName("docs://a/x", { name: "nm" })).toBe("nm");
    // Connector text: invisible characters are shown, never hidden.
    expect(resourceDisplayName("docs://a/x", { name: "a\u202eb" })).toBe("a\\u202eb");
    expect(resourceDisplayName("x".repeat(300)).length).toBeLessThanOrEqual(120);
  });
});

describe("what the model got from a read (CR-6)", () => {
  it("text within Pi's limit is sent whole", () => {
    expect(readOutcome("# Readme\nhello")).toEqual({ kind: "text", bytes: 14 });
  });

  it("text over 20 KB: the start and end were sent, the full copy saved in the sandbox", () => {
    expect(readOutcome(TRUNCATED)).toEqual({
      kind: "truncated",
      sentBytes: 20 * 1024,
      totalBytes: 79360 * 4,
      totalLines: 4100,
      savedAs: "/tmp/pi-mcp-abc.txt",
    });
  });

  it("binaries were saved in the sandbox, with their type and size", () => {
    expect(readOutcome(BINARY)).toEqual({
      kind: "binary",
      mimeType: "application/zip",
      size: "1.5MB",
      savedAs: "/tmp/pi-x.zip",
    });
    expect(
      readOutcome("[Binary resource docs://a/x (unknown type, 10B) could not be saved: disk full]"),
    ).toEqual({ kind: "binary", size: "10B", saveError: "disk full" });
  });

  it("images and empty resources", () => {
    expect(readOutcome("[image]")).toEqual({ kind: "image" });
    expect(readOutcome("Resource docs://a/x is empty.")).toEqual({ kind: "empty" });
    expect(readOutcome("")).toEqual({ kind: "empty" });
  });

  it("formats sizes", () => {
    expect(formatResourceBytes(512)).toBe("512 B");
    expect(formatResourceBytes(20 * 1024)).toBe("20 KB");
    expect(formatResourceBytes(317_440)).toBe("310 KB");
    expect(formatResourceBytes(3.5 * 1024 * 1024)).toBe("3.5 MB");
  });
});

describe("listings", () => {
  const listing = JSON.stringify({
    server: "docs",
    resources: [
      {
        server: "docs",
        uri: "docs://a/readme.md",
        name: "readme",
        title: "Readme",
        mimeType: "text/markdown",
        size: 1234,
        annotations: { lastModified: "2026-12-20T10:00:00Z" },
      },
      { server: "docs", uri: "docs://a/b", name: "b" },
      { server: "docs", name: "no uri" },
    ],
    nextCursor: "c2",
  });

  it("counts entries, notes more pages and servers that failed", () => {
    expect(listingOutcome("list_mcp_resources", listing)).toEqual({
      count: 2,
      more: true,
      names: ["Readme", "b"],
      errors: [],
    });
    const failed = JSON.stringify({
      resourceTemplates: [{ server: "a", uriTemplate: "a://{id}", name: "item" }],
      errors: [{ server: "b", error: "down" }],
    });
    expect(listingOutcome("list_mcp_resource_templates", failed)).toEqual({
      count: 1,
      more: false,
      names: ["item"],
      errors: [{ server: "b", error: "down" }],
    });
    // A listing Pi cut (over 20 KB) is not JSON any more: nothing is claimed.
    expect(listingOutcome("list_mcp_resources", TRUNCATED)).toBeUndefined();
  });

  it("indexes listed resources so a later read gets their name, type, size and date", () => {
    const parts: IndexedPart[] = [
      {
        toolCallId: "l1",
        toolName: "list_mcp_resources",
        args: { server: "docs" },
        result: listing,
      },
      {
        toolCallId: "r1",
        toolName: "read_mcp_resource",
        args: { server: "docs", uri: "docs://a/readme.md" },
        result: "hello",
      },
    ];
    expect(resourceIndex(parts).listed("docs", "docs://a/readme.md")).toEqual({
      name: "readme",
      title: "Readme",
      mimeType: "text/markdown",
      size: 1234,
      lastModified: "2026-12-20T10:00:00Z",
    });
    expect(resourceIndex(parts).listed("other", "docs://a/readme.md")).toBeUndefined();
  });
});

describe("changed since an earlier read", () => {
  const read = (
    id: string,
    result: string | undefined,
    extra: Partial<IndexedPart> = {},
  ): IndexedPart => ({
    toolCallId: id,
    toolName: "read_mcp_resource",
    args: { server: "docs", uri: "docs://a/x" },
    result,
    ...extra,
  });

  it("compares the same URI on the same connector with the read before it", () => {
    const index = resourceIndex([
      read("r1", "v1", { at: 1_000 }),
      read("r2", "v1"),
      read("r3", "v2"),
      read("r4", "v2"),
      read("o1", "v9", { args: { server: "other", uri: "docs://a/x" } }),
    ]);
    expect(index.changed("r1")).toBeUndefined();
    expect(index.changed("r2")).toBeUndefined();
    expect(index.changed("r3")).toEqual({ earlierAt: undefined });
    expect(index.changed("r4")).toBeUndefined();
    expect(index.changed("o1")).toBeUndefined();
  });

  it("says when the earlier read was, when known", () => {
    const index = resourceIndex([read("r1", "v1", { at: 5_000 }), read("r2", "v2")]);
    expect(index.changed("r2")).toEqual({ earlierAt: 5_000 });
  });

  it("ignores where Pi saved copies, failed reads, previews and unknown content", () => {
    const saved = (path: string) => TRUNCATED.replace("/tmp/pi-mcp-abc.txt", path);
    expect(readFingerprint(saved("/tmp/1.txt"))).toBe(readFingerprint(saved("/tmp/2.txt")));
    expect(readFingerprint(BINARY)).toBe(readFingerprint(BINARY.replace("pi-x", "pi-y")));
    const index = resourceIndex([
      read("r1", saved("/tmp/1.txt")),
      read("r2", saved("/tmp/2.txt")),
      read("e1", "boom", { isError: true }),
      read("p1", "partial", { partial: true }),
      read("i1", "[image]"),
      read("i2", "[image]"),
      read("i3", "[image]", { images: ["AAAA"] }),
      read("i4", "[image]", { images: ["BBBB"] }),
    ]);
    expect(index.changed("r2")).toBeUndefined();
    expect(index.changed("e1")).toBeUndefined();
    expect(index.changed("p1")).toBeUndefined();
    // An image whose bytes this page does not have is never claimed changed.
    expect(index.changed("i2")).toBeUndefined();
    expect(index.changed("i4")).toEqual({ earlierAt: undefined });
  });
});
