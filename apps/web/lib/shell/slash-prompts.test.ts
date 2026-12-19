import { describe, expect, it } from "vitest";
import type { ConnectorPrompt } from "../chat/connector-prompts";
import { slashEntries } from "./slash";
import { SLASH_PROMPT, pickedPrompt, promptEntries, promptItems } from "./slash-prompts";

/** KOBE-988: connector prompts in the `/` menu. */
const prompt = (connectorName: string, name: string, enabled = true): ConnectorPrompt => ({
  connectorId: `id-${connectorName}`,
  connectorName,
  name,
  title: name === "summarize" ? "Summarize a table" : null,
  description: null,
  arguments: [],
  enabled,
});
const registry = slashEntries({}, { readOnly: false });

describe("promptEntries", () => {
  it("offers enabled prompts as /<connector>-<prompt>, lowercase and dashed", () => {
    const entries = promptEntries(
      [prompt("Catalyst_2", "summarize"), prompt("jira", "Open Issue"), prompt("x", "off", false)],
      registry,
    );
    expect(entries.map((e) => e.slash)).toEqual(["catalyst-2-summarize", "jira-open-issue"]);
  });

  it("never takes an action's word, a Pi command's or an earlier prompt's", () => {
    const first = registry[0];
    if (!first) throw new Error("no registry entries");
    const taken = [...registry, { ...first, slash: "a-c" }];
    const entries = promptEntries([prompt("a", "b"), prompt("a", "B"), prompt("a", "c")], taken);
    expect(entries.map((e) => e.slash)).toEqual(["a-b"]);
  });
});

describe("promptItems", () => {
  const entries = promptEntries(
    [prompt("catalyst", "summarize"), prompt("jira", "open")],
    registry,
  );

  it("lists prompts whose word starts with what is typed", () => {
    const items = promptItems({ offset: 0, name: "cat", arg: undefined }, entries);
    expect(items).toMatchObject([
      {
        type: SLASH_PROMPT,
        label: "/catalyst-summarize",
        description: "Summarize a table (from catalyst)",
      },
    ]);
    expect(promptItems({ offset: 0, name: "", arg: undefined }, entries)).toHaveLength(2);
  });

  it("after a full word and a space lists that prompt only; picks resolve to it", () => {
    const items = promptItems({ offset: 0, name: "jira-open", arg: "x" }, entries);
    expect(items).toHaveLength(1);
    const item = items[0];
    if (!item) throw new Error("unexpected");
    expect(pickedPrompt(item, entries)?.name).toBe("open");
    expect(promptItems({ offset: 0, name: "jira", arg: "" }, entries)).toEqual([]);
  });
});
