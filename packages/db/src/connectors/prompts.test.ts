import { describe, expect, it } from "vitest";
import {
  CONNECTOR_PROMPT_ARG_VALUE_MAX,
  checkConnectorPrompt,
  checkPromptArguments,
  connectorPromptHash,
} from "./prompts.js";

const entry = {
  name: "summarize",
  title: "Summarize",
  description: "Summarize a table",
  arguments: [
    { name: "table", description: "Table name", required: true },
    { name: "style", required: false },
  ],
  icons: [{ src: "https://x.test/i.png" }],
  _meta: { a: 1 },
};

describe("checkConnectorPrompt (KOBE-988)", () => {
  it("keeps only the definition and drops unknown keys", () => {
    expect(checkConnectorPrompt(entry)).toEqual({
      name: "summarize",
      title: "Summarize",
      description: "Summarize a table",
      arguments: [
        { name: "table", description: "Table name", required: true },
        { name: "style", required: false },
      ],
    });
  });

  it("refuses malformed entries", () => {
    expect(checkConnectorPrompt({ name: "has space" })).toBeNull();
    expect(checkConnectorPrompt({ name: "" })).toBeNull();
    expect(checkConnectorPrompt({ name: "x", arguments: "no" })).toBeNull();
    expect(checkConnectorPrompt({ name: "x", arguments: [{ name: "a b" }] })).toBeNull();
    expect(
      checkConnectorPrompt({ name: "x", arguments: [{ name: "a" }, { name: "a" }] }),
    ).toBeNull();
    expect(checkConnectorPrompt({ name: "x", description: "d".repeat(5000) })).toBeNull();
    expect(checkConnectorPrompt(null)).toBeNull();
  });

  it("hashes the definition independently of key order, and changes with any field", () => {
    const a = checkConnectorPrompt(entry);
    const b = checkConnectorPrompt({
      arguments: entry.arguments,
      description: entry.description,
      title: entry.title,
      name: "summarize",
    });
    if (!a || !b) throw new Error("unexpected");
    expect(connectorPromptHash(a)).toBe(connectorPromptHash(b));
    expect(connectorPromptHash(a)).toMatch(/^[0-9a-f]{64}$/);
    const changed = checkConnectorPrompt({ ...entry, description: "Other" });
    if (!changed) throw new Error("unexpected");
    expect(connectorPromptHash(changed)).not.toBe(connectorPromptHash(a));
  });
});

describe("checkPromptArguments", () => {
  const definition = checkConnectorPrompt(entry);
  if (!definition) throw new Error("unexpected");

  it("accepts declared string arguments and drops empty optional ones", () => {
    expect(checkPromptArguments(definition, { table: "sales", style: "" })).toEqual({
      table: "sales",
    });
  });

  it("refuses unknown, non-string, too long or missing required arguments", () => {
    expect(checkPromptArguments(definition, { table: "t", other: "x" })).toBeUndefined();
    expect(checkPromptArguments(definition, { table: 1 })).toBeUndefined();
    expect(checkPromptArguments(definition, { style: "x" })).toBeUndefined();
    expect(checkPromptArguments(definition, { table: "" })).toBeUndefined();
    expect(
      checkPromptArguments(definition, { table: "x".repeat(CONNECTOR_PROMPT_ARG_VALUE_MAX + 1) }),
    ).toBeUndefined();
  });
});
