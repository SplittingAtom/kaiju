import { describe, expect, it } from "vitest";
import {
  coerceJsonStringArgs,
  JsonArgCoercer,
  MAX_TRACKED_COERCIONS,
  type MessageLike,
  type ToolInfoLike,
} from "./json-args.js";

/** `mcp__exa__agent_run` as gate1 pinned it (2026-12-04), trimmed to the fields that matter. */
const EXA_AGENT_RUN: Record<string, unknown> = {
  type: "object",
  $schema: "http://json-schema.org/draft-07/schema#",
  properties: {
    query: { type: "string", minLength: 1 },
    runId: { type: "string", pattern: "^agent_run_" },
    input: {
      type: "object",
      properties: { data: { type: "array", items: { type: "object" } } },
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      description: "JSON Schema describing the desired research output.",
      additionalProperties: {},
    },
    dataSources: { type: "array", items: { type: "string" } },
    effort: { type: "string", enum: ["low", "high"] },
  },
};

const OUTPUT_SCHEMA = {
  type: "object",
  properties: { markets: { type: "array", items: { type: "object" } } },
};

describe("coerceJsonStringArgs", () => {
  it("parses the Exa agent_run outputSchema sent as a JSON string (KOBE-881)", () => {
    const args = { query: "Christmas markets", outputSchema: JSON.stringify(OUTPUT_SCHEMA) };
    const { args: out, coerced } = coerceJsonStringArgs(args, EXA_AGENT_RUN);
    expect(out).toEqual({ query: "Christmas markets", outputSchema: OUTPUT_SCHEMA });
    expect(coerced).toEqual(["outputSchema"]);
    // Never mutates what it was given.
    expect(typeof args.outputSchema).toBe("string");
  });

  it("parses an array parameter sent as a JSON string, with surrounding whitespace", () => {
    const { args, coerced } = coerceJsonStringArgs(
      { query: "q", dataSources: ' ["web", "news"]\n' },
      EXA_AGENT_RUN,
    );
    expect(args).toEqual({ query: "q", dataSources: ["web", "news"] });
    expect(coerced).toEqual(["dataSources"]);
  });

  it("never coerces a string-typed parameter, even when it holds JSON", () => {
    const args = { query: '{"a":1}', runId: "[1]", effort: "{}" };
    const result = coerceJsonStringArgs(args, EXA_AGENT_RUN);
    expect(result.args).toBe(args);
    expect(result.coerced).toEqual([]);
  });

  it("never coerces when the schema also allows a string", () => {
    const schema = {
      type: "object",
      properties: {
        a: { type: ["object", "string"] },
        b: { anyOf: [{ type: "object" }, { type: "string" }] },
        c: { oneOf: [{ type: "array" }, { type: "string" }] },
      },
    };
    const args = { a: "{}", b: "{}", c: "[]" };
    expect(coerceJsonStringArgs(args, schema)).toEqual({ args, coerced: [] });
  });

  it("follows anyOf / oneOf / type lists without string (optional object params)", () => {
    const schema = {
      type: "object",
      properties: {
        a: { anyOf: [{ type: "object" }, { type: "null" }] },
        b: { oneOf: [{ type: "array" }, { type: "null" }] },
        c: { type: ["object", "null"] },
      },
    };
    const { args, coerced } = coerceJsonStringArgs({ a: '{"x":1}', b: "[2]", c: "{}" }, schema);
    expect(args).toEqual({ a: { x: 1 }, b: [2], c: {} });
    expect(coerced).toEqual(["a", "b", "c"]);
  });

  it("leaves values that do not parse to the declared type", () => {
    const args = {
      outputSchema: "[1, 2]", // array for an object parameter
      dataSources: '{"a":1}', // object for an array parameter
      input: "{not json",
    };
    const nullish = { outputSchema: "null", dataSources: "  " };
    expect(coerceJsonStringArgs(args, EXA_AGENT_RUN)).toEqual({ args, coerced: [] });
    expect(coerceJsonStringArgs(nullish, EXA_AGENT_RUN)).toEqual({ args: nullish, coerced: [] });
  });

  it("leaves parameters the schema does not declare, or declares without a type", () => {
    const schema = { type: "object", properties: { free: { description: "anything" } } };
    const args = { free: "{}", extra: "{}" };
    expect(coerceJsonStringArgs(args, schema)).toEqual({ args, coerced: [] });
    expect(coerceJsonStringArgs(args, { type: "object" })).toEqual({ args, coerced: [] });
  });

  it("does not follow $ref and ignores inherited property names", () => {
    const schema = { type: "object", properties: { a: { $ref: "#/definitions/x" } } };
    expect(coerceJsonStringArgs({ a: "{}" }, schema).coerced).toEqual([]);
    expect(
      coerceJsonStringArgs({ toString: "{}" }, { type: "object", properties: {} }).coerced,
    ).toEqual([]);
  });

  it("keeps a parameter named __proto__ an own key, never the prototype", () => {
    const schema = {
      type: "object",
      properties: { ["__proto__"]: { type: "object" }, b: { type: "array" } },
    };
    const args = JSON.parse('{"__proto__":"{\\"polluted\\":true}","b":"[1]"}') as Record<
      string,
      unknown
    >;
    const { args: out, coerced } = coerceJsonStringArgs(args, schema);
    expect(coerced).toEqual(["__proto__", "b"]);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.keys(out)).toEqual(["__proto__", "b"]);
    expect(Object.getOwnPropertyDescriptor(out, "__proto__")?.value).toEqual({ polluted: true });
    expect((out as { polluted?: unknown }).polluted).toBeUndefined();
    expect(JSON.stringify(out)).toBe('{"__proto__":{"polluted":true},"b":[1]}');
  });

  it("leaves strings over the size bound alone", () => {
    const big = `{"x":"${"a".repeat(1024 * 1024)}"}`;
    expect(coerceJsonStringArgs({ outputSchema: big }, EXA_AGENT_RUN).coerced).toEqual([]);
  });
});

function assistant(content: Record<string, unknown>[]): MessageLike {
  return { role: "assistant", content, stopReason: "toolUse" };
}

const call = (id: string, name: string, args: Record<string, unknown>) => ({
  type: "toolCall",
  id,
  name,
  arguments: args,
});

function coercer(
  tools: ToolInfoLike[] = [{ name: "mcp__exa__agent_run", parameters: EXA_AGENT_RUN }],
) {
  return new JsonArgCoercer(() => tools);
}

describe("JsonArgCoercer.onMessageEnd", () => {
  it("returns a new message with the MCP call's arguments coerced and remembers what changed", () => {
    const c = coercer();
    const original = assistant([
      { type: "text", text: "Researching" },
      call("t1", "mcp__exa__agent_run", {
        query: "q",
        outputSchema: JSON.stringify(OUTPUT_SCHEMA),
      }),
    ]);
    const result = c.onMessageEnd({ message: original });
    expect(result?.message).toEqual(
      assistant([
        { type: "text", text: "Researching" },
        call("t1", "mcp__exa__agent_run", { query: "q", outputSchema: OUTPUT_SCHEMA }),
      ]),
    );
    expect(result?.message).not.toBe(original);
    expect(
      typeof (original.content as { arguments?: { outputSchema?: unknown } }[])[1]?.arguments
        ?.outputSchema,
    ).toBe("string");
    expect(c.take("t1")).toEqual(["outputSchema"]);
    expect(c.take("t1")).toBeUndefined();
  });

  it("returns nothing when no call changes", () => {
    const c = coercer();
    expect(
      c.onMessageEnd({ message: assistant([call("t1", "mcp__exa__agent_run", { query: "q" })]) }),
    ).toBeUndefined();
    expect(c.onMessageEnd({ message: { role: "user", content: "hi" } })).toBeUndefined();
    expect(c.take("t1")).toBeUndefined();
  });

  it("touches only MCP tools Pi knows", () => {
    const schema = { type: "object", properties: { opts: { type: "object" } } };
    const c = coercer([
      { name: "bash", parameters: schema },
      { name: "mcp__exa__agent_run", parameters: EXA_AGENT_RUN },
    ]);
    const message = assistant([
      call("b1", "bash", { opts: "{}" }),
      call("u1", "mcp__other__tool", { opts: "{}" }),
    ]);
    expect(c.onMessageEnd({ message })).toBeUndefined();
  });

  it("skips calls whose arguments failed to parse or are not an object", () => {
    const c = coercer();
    const message = assistant([
      { ...call("t1", "mcp__exa__agent_run", { outputSchema: "{}" }), argumentsError: "bad json" },
      { type: "toolCall", id: "t2", name: "mcp__exa__agent_run", arguments: "{}" },
    ]);
    expect(c.onMessageEnd({ message })).toBeUndefined();
  });

  it("keeps a bounded memory of coerced calls", () => {
    const c = coercer();
    for (let i = 0; i <= MAX_TRACKED_COERCIONS; i += 1) {
      c.onMessageEnd({
        message: assistant([call(`t${i}`, "mcp__exa__agent_run", { outputSchema: "{}" })]),
      });
    }
    expect(c.take("t0")).toBeUndefined();
    expect(c.take(`t${MAX_TRACKED_COERCIONS}`)).toEqual(["outputSchema"]);
  });

  it("never throws on a Pi without getAllTools or with odd tool entries", () => {
    const broken = new JsonArgCoercer(() => {
      throw new Error("no tools");
    });
    const message = assistant([call("t1", "mcp__exa__agent_run", { outputSchema: "{}" })]);
    expect(broken.onMessageEnd({ message })).toBeUndefined();
    const odd = new JsonArgCoercer(() => [{ name: "mcp__exa__agent_run", parameters: null }]);
    expect(odd.onMessageEnd({ message })).toBeUndefined();
  });
});
