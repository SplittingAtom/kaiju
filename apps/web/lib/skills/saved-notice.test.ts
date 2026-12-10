import { describe, expect, it } from "vitest";
import { saveRefusedText } from "./saved-notice";

describe("Save skill to Workbench refused (KOBE-963)", () => {
  it("explains a refusal during the agent's turn", () => {
    const text = saveRefusedText({ code: "agent_turn", message: "The agent is working." });
    expect(text.short).toBe("Not saved yet");
    expect(text.full).toMatch(/^The agent is working on this skill draft right now\./);
    expect(text.full).toContain("save again when the agent's turn ends");
  });

  it("passes any other refusal on as the server said it", () => {
    expect(saveRefusedText({ code: "invalid_skill", message: "No SKILL.md." })).toEqual({
      short: "Not saved",
      full: "No SKILL.md.",
    });
  });
});
