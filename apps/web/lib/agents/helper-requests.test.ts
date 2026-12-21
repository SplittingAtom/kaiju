import { describe, expect, it } from "vitest";
import { AGENT_HELPERS, helperRequest } from "./helper-requests";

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
  });
});
