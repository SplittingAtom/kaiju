import { describe, expect, it } from "vitest";
import {
  checkConnectorResourceTemplate,
  connectorResourceTemplateHash,
  resourceOpOfPiTool,
  resourceTemplateDefinitionText,
  resourceUriFacts,
  resourceUriFault,
} from "./resources.js";

describe("resourceUriFault (KOBE-1119, CR-5)", () => {
  it("allows any URI with a scheme", () => {
    for (const uri of [
      "file:///data/report.csv",
      "https://example.com/x?y=1",
      "postgres://db/schema/sales",
      "custom+x:thing",
    ]) {
      expect(resourceUriFault(uri)).toBeUndefined();
    }
  });

  it("refuses ui://, malformed and oversized URIs", () => {
    expect(resourceUriFault("ui://app/view")).toBe("ui");
    expect(resourceUriFault("UI://app/view")).toBe("ui");
    expect(resourceUriFault("")).toBe("empty");
    expect(resourceUriFault(42)).toBe("empty");
    expect(resourceUriFault("no-scheme/path")).toBe("no_scheme");
    expect(resourceUriFault("file:///a\nb")).toBe("control");
    expect(resourceUriFault("file:///a\u0085b")).toBe("control");
    expect(resourceUriFault(`file:///${"a".repeat(2048)}`)).toBe("too_long");
    // 2 KiB in UTF-8 bytes, not characters.
    expect(resourceUriFault(`file:///${"é".repeat(1021)}`)).toBe("too_long");
  });

  it("refuses what cannot travel as a header only when asked", () => {
    expect(resourceUriFault("file:///résumé.pdf")).toBeUndefined();
    expect(resourceUriFault("file:///résumé.pdf", { headerSafe: true })).toBe("not_header_safe");
    expect(resourceUriFault("file:///a b", { headerSafe: true })).toBeUndefined();
    expect(resourceUriFault("file:///a ", { headerSafe: true })).toBe("not_header_safe");
  });
});

describe("resourceUriFacts (CR-9)", () => {
  it("keeps the hash and the lower-cased scheme, never the URI", () => {
    const facts = resourceUriFacts("HTTPS://customer.example/acme");
    expect(facts.scheme).toBe("https");
    expect(facts.uriSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(facts)).not.toContain("acme");
  });
});

describe("checkConnectorResourceTemplate (CR-2)", () => {
  const entry = {
    uriTemplate: "db://tables/{table}",
    name: "table",
    title: "Table",
    description: "One table's description",
    mimeType: "application/json",
    icons: [{ src: "https://x.test/i.png" }],
    _meta: { a: 1 },
  };

  it("keeps only the definition", () => {
    expect(checkConnectorResourceTemplate(entry)).toEqual({
      uriTemplate: "db://tables/{table}",
      name: "table",
      title: "Table",
      description: "One table's description",
      mimeType: "application/json",
    });
  });

  it("refuses ui:// and malformed entries", () => {
    expect(checkConnectorResourceTemplate({ ...entry, uriTemplate: "ui://x/{y}" })).toBeNull();
    expect(checkConnectorResourceTemplate({ ...entry, name: "" })).toBeNull();
    expect(checkConnectorResourceTemplate({ ...entry, mimeType: "not a type" })).toBeNull();
    expect(checkConnectorResourceTemplate({ ...entry, description: 5 })).toBeNull();
    expect(checkConnectorResourceTemplate([entry])).toBeNull();
  });

  it("hashes the definition, so any change is a new pin", () => {
    const a = checkConnectorResourceTemplate(entry);
    const b = checkConnectorResourceTemplate({ ...entry, description: "changed" });
    const c = checkConnectorResourceTemplate({ ...entry, icons: [] });
    if (a === null || b === null || c === null) throw new Error("not pinnable");
    expect(connectorResourceTemplateHash(a)).not.toBe(connectorResourceTemplateHash(b));
    expect(connectorResourceTemplateHash(a)).toBe(connectorResourceTemplateHash(c));
    expect(resourceTemplateDefinitionText(b)).toContain("description:\nchanged");
  });
});

describe("resourceOpOfPiTool (CR-4)", () => {
  it("maps Pi's three tool names, nothing else", () => {
    expect(resourceOpOfPiTool("read_mcp_resource")).toBe("resource_read");
    expect(resourceOpOfPiTool("list_mcp_resources")).toBe("resource_list");
    expect(resourceOpOfPiTool("list_mcp_resource_templates")).toBe("resource_templates");
    expect(resourceOpOfPiTool("mcp__x__read_mcp_resource")).toBeUndefined();
  });
});
