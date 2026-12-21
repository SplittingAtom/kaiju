import { describe, expect, it } from "vitest";
import { AGENT_HELPERS, helperRequest, promptSelectionRequest } from "./helper-requests";

/** KOBE-1035 (spec 5.11, 5.14): helper requests and icon suggestions. */
describe("helper requests", () => {
  it("each names agent-creator and the agent, and asks through the draft tools", () => {
    const agent = { id: "0b6f1c9e-2d4a-4e7b-9c3f-1a2b3c4d5e6f", name: "Reporter" };
    for (const h of AGENT_HELPERS) {
      const text = helperRequest(h, agent);
      expect(text).toMatch(/agent-creator/);
      expect(text).toContain(agent.id);
      expect(text).toMatch(/_agent_|agent_draft/);
    }
    expect(helperRequest("tighten-tools", agent)).toMatch(/Narrow only/);
    expect(helperRequest("compare-models", agent)).toMatch(/only when I say yes/);
    // KOBE-1040: reads the scenarios it has first, then adds new ones with the tool.
    expect(helperRequest("suggest-scenarios", agent)).toMatch(
      /read_agent_draft \(include scenarios\).*edit_agent_scenarios/,
    );
  });
});

describe("promptSelectionRequest (KOBE-1039)", () => {
  it("quotes the selection fenced, with the instruction, scoped to the prompt", () => {
    const text = promptSelectionRequest({
      agent: { id: "a1", name: "Helper" },
      selection: "Be ```brief```.",
      instruction: "  Make it warmer ",
    });
    expect(text).toContain('my agent "Helper" (agent id a1)');
    expect(text).toContain("````\nBe ```brief```.\n````");
    expect(text).toContain("Change: Make it warmer");
    expect(text).toContain("edit_agent_draft");
  });
});
