import { describe, expect, it } from "vitest";
import { resourceGateReasons, resourceRunRefusal } from "./gate.js";
import type { ResourceConnector } from "./state.js";

const docs: ResourceConnector = {
  id: "c1",
  name: "docs",
  url: "https://docs.test/mcp",
  authKind: "none",
  exposure: "read_only",
};
const modern: ResourceConnector = {
  ...docs,
  id: "c2",
  name: "modern",
  protocol: { era: "modern", version: "2026-07-28" },
};

const codes = (r: { code: string }[]) => r.map((x) => x.code);

describe("resourceGateReasons (KOBE-1119, CR-4/CR-5)", () => {
  it("allows a read of a resource-enabled connector", () => {
    expect(
      resourceGateReasons("resource_read", { server: "docs", uri: "file:///a" }, [docs]),
    ).toEqual([]);
  });

  it("refuses a connector without resources on, and a read without a server", () => {
    expect(
      codes(resourceGateReasons("resource_read", { server: "other", uri: "x:y" }, [docs])),
    ).toEqual(["not_available"]);
    expect(codes(resourceGateReasons("resource_read", { uri: "x:y" }, [docs]))).toEqual([
      "invalid_input",
    ]);
    expect(codes(resourceGateReasons("resource_list", { server: 5 }, [docs]))).toEqual([
      "invalid_input",
    ]);
  });

  it("refuses ui:// and malformed URIs; header-safety only on the 2026-07-28 era", () => {
    expect(
      codes(resourceGateReasons("resource_read", { server: "docs", uri: "ui://a/b" }, [docs])),
    ).toEqual(["invalid_input"]);
    expect(
      resourceGateReasons("resource_read", { server: "docs", uri: "file:///é" }, [docs]),
    ).toEqual([]);
    expect(
      codes(resourceGateReasons("resource_read", { server: "modern", uri: "file:///é" }, [modern])),
    ).toEqual(["invalid_input"]);
  });

  it("a listing without a server needs one connector with resources", () => {
    expect(resourceGateReasons("resource_list", {}, [docs])).toEqual([]);
    expect(codes(resourceGateReasons("resource_templates", {}, []))).toEqual(["not_available"]);
  });
});

describe("resourceRunRefusal", () => {
  const run = { mcpConnectorIds: ["c1"], connectorsOff: [] as string[] };
  it("needs the connector in the run and not turned off", () => {
    expect(resourceRunRefusal({ server: "docs" }, [docs], run)).toBeUndefined();
    expect(
      resourceRunRefusal({ server: "docs" }, [docs], { ...run, connectorsOff: ["c1"] })?.code,
    ).toBe("connector_not_in_run");
    expect(resourceRunRefusal({ server: "modern" }, [docs, modern], run)?.code).toBe(
      "connector_not_in_run",
    );
    expect(resourceRunRefusal({}, [modern], run)?.code).toBe("connector_not_in_run");
  });
});
