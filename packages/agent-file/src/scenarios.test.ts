import { describe, expect, it } from "vitest";
import {
  AGENT_FILE_LIMITS,
  parseAgentFile,
  serializeAgentFile,
  type AgentDefinition,
} from "./index.js";

// Scenarios in the agent file's Kaiju metadata (KOBE-1032, spec agent-builder 5.7): exported as
// `kaiju.scenarios`, read back by import, never part of the definition itself.

const definition: AgentDefinition = {
  frontmatter: { name: "Helper", starters: ["Hi"] },
  prompt: "You help.",
};

const scenarios = [
  { title: "Greets", prompt: "Say hello\nin two lines.", expected: "Greets the member politely." },
  { title: "No expectation", prompt: "What can you do?" },
];

describe("agent file scenarios", () => {
  it("round-trips scenarios through export and import", () => {
    const file = serializeAgentFile(definition, { scenarios });
    expect(file).toContain("kaiju:");
    const parsed = parseAgentFile(file);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.definition).toEqual(definition);
    expect(parsed.scenarios).toEqual(scenarios);
    // The canonical export is stable.
    expect(serializeAgentFile(parsed.definition, { scenarios: parsed.scenarios ?? [] })).toBe(file);
  });

  it("writes no kaiju block without scenarios, and reads none", () => {
    const file = serializeAgentFile(definition, { scenarios: [] });
    expect(file).toBe(serializeAgentFile(definition));
    expect(file).not.toContain("kaiju");
    const parsed = parseAgentFile(file);
    expect(parsed.ok && parsed.scenarios).toBeUndefined();
  });

  it("refuses more than 25 scenarios, unknown keys and empty prompts", () => {
    const many = Array.from({ length: 26 }, (_, i) => ({ title: `S${i}`, prompt: "p" }));
    const tooMany = parseAgentFile(serializeAgentFile(definition, { scenarios: many }));
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.issues[0]?.path).toBe("frontmatter.kaiju.scenarios");

    const unknown = parseAgentFile("---\nname: X\nkaiju:\n  secrets: [a]\n---\nP\n");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.issues[0]?.message).toContain("unknown key");

    const empty = parseAgentFile(
      '---\nname: X\nkaiju:\n  scenarios:\n    - title: T\n      prompt: ""\n---\nP\n',
    );
    expect(empty.ok).toBe(false);
  });

  it("refuses an over-long scenario prompt", () => {
    const long = [{ title: "Long", prompt: "x".repeat(AGENT_FILE_LIMITS.scenarioPrompt + 1) }];
    const parsed = parseAgentFile(serializeAgentFile(definition, { scenarios: long }));
    expect(parsed.ok).toBe(false);
  });

  it("keeps the frontmatter's own size limit apart from the scenarios'", () => {
    // 25 scenarios of 8,000 characters are far over the 16 KiB frontmatter limit, yet valid.
    const big = Array.from({ length: 25 }, (_, i) => ({
      title: `S${i}`,
      prompt: "y".repeat(AGENT_FILE_LIMITS.scenarioPrompt),
    }));
    const parsed = parseAgentFile(serializeAgentFile(definition, { scenarios: big }));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.scenarios).toHaveLength(25);
  });
});
