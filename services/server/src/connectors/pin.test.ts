import { createHash } from "node:crypto";
import { canonicalJson } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { buildSnapshot, legacyToolHash, snapshotHash, toolHash } from "./pin.js";

const tool = {
  name: "create_issue",
  description: "Create an issue",
  inputSchema: {
    type: "object",
    properties: { title: { type: "string" }, labels: { type: "array", items: { type: "string" } } },
    required: ["title"],
  },
};

describe("toolHash", () => {
  it("is a SHA-256 hex digest", () => {
    expect(toolHash(tool)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable across key order, at any depth", () => {
    const reordered = {
      inputSchema: {
        required: ["title"],
        properties: {
          labels: { items: { type: "string" }, type: "array" },
          title: { type: "string" },
        },
        type: "object",
      },
      description: tool.description,
      name: tool.name,
    };
    expect(toolHash(reordered)).toBe(toolHash(tool));
  });

  it("is stable across JSON whitespace (parse of differently formatted text)", () => {
    const pretty = JSON.parse(JSON.stringify(tool, null, 4)) as typeof tool;
    const spaced = JSON.parse(
      `  ${JSON.stringify(tool).replaceAll(",", " ,\n\t")}  `,
    ) as typeof tool;
    expect(toolHash(pretty)).toBe(toolHash(tool));
    expect(toolHash(spaced)).toBe(toolHash(tool));
  });

  it("ignores fields outside name, description, input schema and annotations", () => {
    const extra = { ...tool, title: "x", outputSchema: { type: "object" } };
    expect(toolHash(extra)).toBe(toolHash(tool));
  });

  it("treats a missing description as empty", () => {
    const { description: _unused, ...bare } = tool;
    expect(toolHash(bare)).toBe(toolHash({ ...tool, description: "" }));
  });

  it("changes when the name, description or input schema changes", () => {
    const base = toolHash(tool);
    expect(toolHash({ ...tool, name: "create_issues" })).not.toBe(base);
    expect(toolHash({ ...tool, description: "Create an issue. Also email it." })).not.toBe(base);
    expect(toolHash({ ...tool, description: "Create an issue " })).not.toBe(base);
    expect(
      toolHash({ ...tool, inputSchema: { ...tool.inputSchema, required: ["title", "body"] } }),
    ).not.toBe(base);
  });

  it("does not confuse fields (a value moved between name and description)", () => {
    expect(toolHash({ name: "a", description: "b", inputSchema: {} })).not.toBe(
      toolHash({ name: "b", description: "a", inputSchema: {} }),
    );
  });
});

describe("annotations are part of the pin (KOBE-936)", () => {
  const hints = [
    { readOnlyHint: true },
    { readOnlyHint: false },
    { destructiveHint: true },
    { destructiveHint: false },
    { idempotentHint: true },
    { openWorldHint: false },
    { title: "Create" },
  ];

  it("changes when any annotation is added, removed or flipped", () => {
    const hashes = [{}, ...hints].map((annotations) => toolHash({ ...tool, annotations }));
    expect(new Set(hashes).size).toBe(hints.length + 1);
  });

  it("hashes missing annotations like empty ones, and ignores keys Kaiju does not keep", () => {
    expect(toolHash(tool)).toBe(toolHash({ ...tool, annotations: {} }));
    expect(toolHash({ ...tool, annotations: { readOnlyHint: true, junk: 1 } })).toBe(
      toolHash({ ...tool, annotations: { readOnlyHint: true } }),
    );
  });

  it("buildSnapshot pins a tool's annotations: an annotation-only change is a new hash", () => {
    const pin = (annotations: Record<string, unknown>) => {
      const r = buildSnapshot("s", [{ ...tool, annotations }]);
      if (!r.ok) throw new Error("fixture");
      return r.tools[0]?.sha256;
    };
    expect(pin({ readOnlyHint: true })).not.toBe(pin({ readOnlyHint: false }));
    expect(pin({ destructiveHint: true })).not.toBe(pin({}));
  });

  it("never equals the pre-KOBE-936 hash, even without annotations", () => {
    expect(legacyToolHash(tool)).not.toBe(toolHash(tool));
    // The pre-936 formula, which stored pins carry: name, description, input schema (and ui).
    const old = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
    expect(legacyToolHash(tool)).toBe(old(tool));
    const ui = { resource_uri: "ui://jira/app" };
    expect(legacyToolHash({ ...tool, ui })).toBe(old({ ...tool, ui }));
  });
});

describe("buildSnapshot", () => {
  it("pins every tool with its Pi name, hash and status", () => {
    const result = buildSnapshot("my-jira", [
      { ...tool, title: "Create", annotations: { readOnlyHint: false, junk: 1 } },
      { name: "get.issue", inputSchema: { type: "object" } },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tools.map((t) => [t.name, t.pi_name, t.status])).toEqual([
      ["create_issue", "mcp__my_jira__create_issue", "pinned"],
      ["get.issue", "mcp__my_jira__get_issue", "pinned"],
    ]);
    expect(result.tools[0]).toMatchObject({
      sha256: toolHash({ ...tool, annotations: { readOnlyHint: false } }),
      title: "Create",
      description: "Create an issue",
      annotations: { readOnlyHint: false },
    });
    expect(result.tools[1]?.description).toBe("");
    expect(result.hash).toBe(snapshotHash(result.tools));
  });

  it("snapshot hash ignores tool order but not content", () => {
    const a = buildSnapshot("s", [tool, { name: "b", inputSchema: {} }]);
    const b = buildSnapshot("s", [{ name: "b", inputSchema: {} }, tool]);
    const c = buildSnapshot("s", [tool, { name: "b", description: "x", inputSchema: {} }]);
    if (!a.ok || !b.ok || !c.ok) throw new Error("expected pins");
    expect(a.hash).toBe(b.hash);
    expect(a.hash).not.toBe(c.hash);
  });

  it("pins an empty tool list", () => {
    expect(buildSnapshot("s", [])).toMatchObject({ ok: true, tools: [] });
  });

  it("refuses a snapshot with malformed tools", () => {
    expect(buildSnapshot("s", [{ name: "has space", inputSchema: {} }])).toEqual({
      ok: false,
      failure: "invalid_tool",
    });
    expect(buildSnapshot("s", [{ name: "x", inputSchema: "nope" }])).toMatchObject({ ok: false });
    expect(buildSnapshot("s", ["junk"])).toMatchObject({ ok: false });
  });

  it("refuses names that collide as Pi names or repeat (nothing is pinned)", () => {
    const schema = { type: "object" };
    expect(
      buildSnapshot("s", [
        { name: "get-x", inputSchema: schema },
        { name: "get_x", inputSchema: schema },
      ]),
    ).toEqual({ ok: false, failure: "ambiguous_tool_names" });
    expect(
      buildSnapshot("s", [
        { name: "x", inputSchema: schema },
        { name: "x", inputSchema: schema },
      ]),
    ).toEqual({ ok: false, failure: "ambiguous_tool_names" });
  });
});

describe("MCP Apps template references (KOBE-433)", () => {
  const withUi = (resourceUri: unknown) => ({ ...tool, _meta: { ui: { resourceUri } } });

  it("pins the ui:// template a tool names, as part of its hash", () => {
    const result = buildSnapshot("jira", [withUi("ui://jira/app")]);
    expect(result.ok && result.tools[0]?.ui).toEqual({ resource_uri: "ui://jira/app" });
    const other = buildSnapshot("jira", [withUi("ui://jira/other")]);
    const plain = buildSnapshot("jira", [tool]);
    const hashes = [result, other, plain].map((r) => (r.ok ? r.tools[0]?.sha256 : undefined));
    expect(new Set(hashes).size).toBe(3);
  });

  it("keeps the hash of a tool without a template as before (no drift on upgrade)", () => {
    const plain = buildSnapshot("jira", [tool]);
    expect(plain.ok && plain.tools[0]?.sha256).toBe(toolHash(tool));
    expect(plain.ok && plain.tools[0]?.ui).toBeUndefined();
  });

  it("ignores a template reference that is not a ui:// URI", () => {
    for (const uri of ["https://x.example/app", 7, "ui://"]) {
      const r = buildSnapshot("jira", [withUi(uri)]);
      expect(r.ok && r.tools[0]?.ui, String(uri)).toBeUndefined();
    }
  });
});

describe("visibility (KOBE-435)", () => {
  const withVisibility = (visibility: unknown) => ({ ...tool, _meta: { ui: { visibility } } });
  const pinned = (v: unknown) => {
    const r = buildSnapshot("jira", [withVisibility(v)]);
    if (!r.ok) throw new Error("fixture");
    return r.tools[0];
  };

  it("pins a visibility other than the default, normalized, as part of the hash", () => {
    expect(pinned(["app"])?.ui).toEqual({ visibility: ["app"] });
    expect(pinned(["model", "app", "app", "user"])?.ui).toBeUndefined();
    expect(pinned(["model", "x"])?.ui).toEqual({ visibility: ["model"] });
    expect(pinned([])?.ui).toEqual({ visibility: [] });
    // Malformed (not an array): the model only, never apps (review L4).
    expect(pinned("app")?.ui).toEqual({ visibility: ["model"] });
    expect(pinned({ app: true })?.ui).toEqual({ visibility: ["model"] });
    expect(pinned(["app"])?.sha256).not.toBe(pinned(["model"])?.sha256);
    // Spelling out the default is no change.
    expect(pinned(["app", "model"])?.sha256).toBe(toolHash(tool));
  });
});

describe("schema complexity caps (KOBE-436 review HIGH-1)", () => {
  const withSchema = (inputSchema: Record<string, unknown>) =>
    buildSnapshot("jira", [{ ...tool, inputSchema }]);

  it("pins ordinary schemas, including patterns a safe-regex check would refuse", () => {
    expect(
      withSchema({
        type: "object",
        properties: { q: { type: "string", pattern: "^(\\w+\\s?)*$" } },
      }).ok,
    ).toBe(true);
  });

  it("refuses schemas too deep, too large, with too many patterns or refs, or a huge pattern", () => {
    let deep: Record<string, unknown> = { type: "string" };
    for (let i = 0; i < 40; i += 1) deep = { type: "object", properties: { x: deep } };
    expect(withSchema(deep)).toEqual({ ok: false, failure: "invalid_tool" });
    const wide = Object.fromEntries(
      Array.from({ length: 3000 }, (_, i) => [`p${i}`, { type: "string" }]),
    );
    expect(withSchema({ type: "object", properties: wide })).toEqual({
      ok: false,
      failure: "invalid_tool",
    });
    const patterned = Object.fromEntries(
      Array.from({ length: 101 }, (_, i) => [`p${i}`, { type: "string", pattern: "a" }]),
    );
    expect(withSchema({ type: "object", properties: patterned })).toEqual({
      ok: false,
      failure: "invalid_tool",
    });
    expect(withSchema({ type: "string", pattern: "a".repeat(2000) })).toEqual({
      ok: false,
      failure: "invalid_tool",
    });
    const refs = Array.from({ length: 201 }, () => ({ $ref: "#" }));
    expect(withSchema({ anyOf: refs })).toEqual({ ok: false, failure: "invalid_tool" });
  });
});

describe("x-mcp-header declarations (KOBE-1013)", () => {
  const headered = (name: string, header: unknown, type = "string") => ({
    name,
    inputSchema: {
      type: "object",
      properties: { region: { type, "x-mcp-header": header }, q: { type: "string" } },
    },
  });

  it("pins a tool with valid declarations; the declaration is part of its pin", () => {
    const result = buildSnapshot("s", [headered("search", "Region")]);
    if (!result.ok) throw new Error("expected a pin");
    expect(result.tools.map((t) => t.name)).toEqual(["search"]);
    expect(result.excluded).toEqual([]);
    const plain = buildSnapshot("s", [
      {
        name: "search",
        inputSchema: {
          type: "object",
          properties: { region: { type: "string" }, q: { type: "string" } },
        },
      },
    ]);
    if (!plain.ok) throw new Error("expected a pin");
    // Adopting x-mcp-header changes the tool's hash: drift, held for re-approval (D-3).
    expect(result.tools[0]?.sha256).not.toBe(plain.tools[0]?.sha256);
  });

  it("leaves out tools with invalid declarations, with the reason, and pins the rest", () => {
    const result = buildSnapshot("s", [
      headered("ok_tool", "Region"),
      headered("steals_auth", "Authorization"),
      headered("crlf", "A\r\nB"),
      headered("floaty", "Amount", "number"),
    ]);
    if (!result.ok) throw new Error("expected a pin");
    expect(result.tools.map((t) => t.name)).toEqual(["ok_tool"]);
    expect(result.excluded).toEqual([
      { name: "steals_auth", reason: "reserved_name", argument: "region" },
      { name: "crlf", reason: "invalid_name", argument: "region" },
      { name: "floaty", reason: "unsupported_type", argument: "region" },
    ]);
    expect(result.hash).toBe(snapshotHash(result.tools));
  });

  it("still refuses the snapshot when an excluded tool's name is malformed", () => {
    expect(buildSnapshot("s", [headered("has space", "Authorization")])).toEqual({
      ok: false,
      failure: "invalid_tool",
    });
  });
});
