import { describe, expect, it } from "vitest";
import {
  MAX_RESOURCE_PAGES,
  RESOURCE_ENTRY_MAX_BYTES,
  checkResourceEntry,
  checkTemplateEntry,
  megabytes,
  readContents,
  readStreamCap,
  resourceUriFault,
  templateDefinitionKey,
  walkListing,
} from "./resources.js";
import type { Next } from "./upstream-session.js";

/** KOBE-1120: the proxy's bounds on connector resource listings and reads (pure parts). */

/** A paging upstream: `total` resources, `size` per page, cursor = start index. */
function pager(total: number, size: number, key = "resources") {
  const calls: (string | undefined)[] = [];
  const next: Next = (_method, params) => {
    const start = typeof params.cursor === "string" ? Number(params.cursor) : 0;
    calls.push(params.cursor as string | undefined);
    const end = Math.min(start + size, total);
    const entries = Array.from({ length: end - start }, (_, i) =>
      key === "resources"
        ? { uri: `docs://r${start + i}`, name: `r${start + i}`, _meta: { x: 1 }, icons: [{}] }
        : { uriTemplate: `docs://t${start + i}/{id}`, name: `t${start + i}` },
    );
    return Promise.resolve({
      ok: true,
      result: { [key]: entries, ...(end < total ? { nextCursor: String(end) } : {}) },
    });
  };
  return { next, calls };
}

describe("resourceUriFault (CR-5)", () => {
  it("accepts ordinary URIs of any scheme", () => {
    for (const uri of ["docs://readme", "file:///a/b.txt", "https://x.example/a?b=c", "s3://b/k"]) {
      expect(resourceUriFault(uri)).toBeUndefined();
    }
  });

  it("refuses ui://, empty, schemeless, control characters and over 2 KiB", () => {
    expect(resourceUriFault("ui://app/view")).toBe("ui");
    expect(resourceUriFault("Ui://app/view")).toBe("ui");
    expect(resourceUriFault("")).toBe("empty");
    expect(resourceUriFault(42)).toBe("empty");
    expect(resourceUriFault("readme")).toBe("no_scheme");
    expect(resourceUriFault("docs://a\u0000b")).toBe("control");
    expect(resourceUriFault("docs://a\u0085b")).toBe("control");
    expect(resourceUriFault(`docs://${"a".repeat(2042)}`)).toBe("too_long");
    expect(resourceUriFault(`docs://${"a".repeat(2041)}`)).toBeUndefined();
  });

  it("refuses what cannot be an Mcp-Name header only when asked", () => {
    expect(resourceUriFault("docs://café")).toBeUndefined();
    expect(resourceUriFault("docs://café", { headerSafe: true })).toBe("not_header_safe");
    expect(resourceUriFault("docs://a b", { headerSafe: true })).toBeUndefined();
    expect(resourceUriFault("docs://a ", { headerSafe: true })).toBe("not_header_safe");
  });
});

describe("listing entries", () => {
  it("drops _meta and icons, leaves out MCP Apps entries, refuses malformed and huge ones", () => {
    expect(checkResourceEntry({ uri: "docs://a", name: "a", _meta: {}, icons: [] })).toEqual({
      kind: "ok",
      entry: { uri: "docs://a", name: "a" },
    });
    expect(checkResourceEntry({ uri: "ui://a", name: "a" }).kind).toBe("skipped");
    expect(
      checkResourceEntry({ uri: "docs://a", name: "a", mimeType: "text/html; profile=mcp-app" })
        .kind,
    ).toBe("skipped");
    expect(checkResourceEntry({ uri: "docs://a" }).kind).toBe("invalid");
    expect(checkResourceEntry({ uri: "nope", name: "a" }).kind).toBe("invalid");
    expect(
      checkResourceEntry({
        uri: "docs://a",
        name: "a",
        description: "d".repeat(RESOURCE_ENTRY_MAX_BYTES),
      }).kind,
    ).toBe("invalid");
    expect(checkTemplateEntry({ uriTemplate: "ui://app/{id}", name: "a" }).kind).toBe("skipped");
    expect(checkTemplateEntry({ uriTemplate: "docs://{p}", name: "p" }).kind).toBe("ok");
  });

  it("matches templates on their pinned definition (empty fields count as absent)", () => {
    const a = templateDefinitionKey({ uriTemplate: "docs://{p}", name: "p", title: "", x: 1 });
    expect(a).toBe(templateDefinitionKey({ name: "p", uriTemplate: "docs://{p}" }));
    expect(a).not.toBe(templateDefinitionKey({ uriTemplate: "docs://{p}", name: "p", title: "T" }));
    expect(templateDefinitionKey({ name: "p" })).toBeUndefined();
  });
});

describe("walkListing", () => {
  it("walks every page from the cursor", async () => {
    const { next, calls } = pager(25, 10);
    const walked = await walkListing(next, "resources/list", { maxEntries: 1000 });
    expect(walked.ok && walked.listing.entries.length).toBe(25);
    expect(walked.ok && walked.listing.truncated).toBe(false);
    expect(calls).toEqual([undefined, "10", "20"]);
    const from = await walkListing(pager(25, 10).next, "resources/list", {
      maxEntries: 1000,
      cursor: "20",
    });
    expect(from.ok && from.listing.entries.length).toBe(5);
  });

  it("stops at the entry cap with whole pages and keeps the cursor", async () => {
    const walked = await walkListing(pager(50, 10).next, "resources/list", { maxEntries: 15 });
    expect(walked.ok && walked.listing).toMatchObject({
      count: 15,
      truncated: true,
      nextCursor: "20",
    });
  });

  it("stops after the page cap", async () => {
    const { next, calls } = pager(1000, 1);
    const walked = await walkListing(next, "resources/list", { maxEntries: 1000 });
    expect(calls).toHaveLength(MAX_RESOURCE_PAGES);
    expect(walked.ok && walked.listing).toMatchObject({ count: 20, truncated: true });
  });

  it("counts without keeping entries", async () => {
    const walked = await walkListing(pager(35, 10).next, "resources/list", {
      maxEntries: 0,
      countOnly: true,
    });
    expect(walked.ok && walked.listing).toMatchObject({ count: 35, entries: [], truncated: false });
  });

  it("walks templates under their own key, and refuses a page without the array", async () => {
    const walked = await walkListing(
      pager(3, 2, "resourceTemplates").next,
      "resources/templates/list",
      {
        maxEntries: 200,
      },
    );
    expect(walked.ok && walked.listing.count).toBe(3);
    const bad = await walkListing(
      () => Promise.resolve({ ok: true, result: {} }),
      "resources/list",
      {
        maxEntries: 10,
      },
    );
    expect(bad).toEqual({ ok: false, result: { ok: false, failure: "protocol_error" } });
  });
});

describe("readContents (CR-6)", () => {
  it("passes text and base64 parts and counts decoded bytes", () => {
    const read = readContents(
      {
        contents: [
          { uri: "docs://a", mimeType: "text/plain", text: "héllo", _meta: { x: 1 } },
          { uri: "docs://b", blob: Buffer.from("abcd").toString("base64") },
        ],
        _meta: { y: 2 },
      },
      100,
    );
    expect(read).toEqual({
      ok: true,
      bytes: 10,
      contents: [
        { uri: "docs://a", mimeType: "text/plain", text: "héllo" },
        { uri: "docs://b", blob: "YWJjZA==" },
      ],
    });
  });

  it("refuses over the cap (decoded size, not the listed one) and malformed parts", () => {
    const blob = Buffer.alloc(3000).toString("base64");
    expect(readContents({ contents: [{ uri: "x:a", blob }] }, 2999)).toEqual({
      ok: false,
      reason: "too_large",
      bytes: 3000,
    });
    expect(readContents({ contents: [{ uri: "x:a", blob }] }, 3000).ok).toBe(true);
    expect(readContents({ contents: [{ uri: "x:a", blob: "@@@" }] }, 10)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(readContents({ contents: [{ text: "no uri" }] }, 10).ok).toBe(false);
    expect(readContents({}, 10).ok).toBe(false);
  });

  it("cuts the stream a little above what base64 needs, and words sizes in MB", () => {
    expect(readStreamCap(3 * 1024 * 1024)).toBe(4 * 1024 * 1024 + 64 * 1024);
    expect(megabytes(4 * 1024 * 1024)).toBe("4 MB");
    expect(megabytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});
