import { describe, expect, it } from "vitest";
import { judgeMessages, judgedPrompts, writtenPrompts } from "./prompt.js";

const skill = { name: "sales-report", description: "Builds sales reports." };

describe("trigger test prompts (KOBE-964)", () => {
  it("fences the skill and numbers the prompts on one line each, never saying which should fire", () => {
    const messages = judgeMessages(skill, ["Make a report\nnow", "Hi"], "abc") ?? [];
    const user = messages[1]?.content ?? "";
    expect(user).toContain("<<<skill abc>>>");
    expect(user).toContain("1. Make a report now\n2. Hi");
    expect(messages.map((m) => m.content).join("\n")).not.toMatch(/near.miss|should.trigger/i);
  });

  it("reads written prompts leniently, unique, and needs both kinds", () => {
    const reply =
      'Sure:\n```json\n{"should_trigger": ["A", "A", " B "], "near_miss": ["C", 3, ""]}\n```';
    expect(writtenPrompts(reply)).toEqual([
      { prompt: "A", shouldTrigger: true },
      { prompt: "B", shouldTrigger: true },
      { prompt: "C", shouldTrigger: false },
    ]);
    expect(writtenPrompts('{"should_trigger": ["A"], "near_miss": []}')).toBeNull();
    expect(writtenPrompts("no")).toBeNull();
  });

  it("takes a verdict only when every prompt is judged once", () => {
    const ok = '{"results": [{"n": 2, "load": false}, {"n": 1, "load": true, "reason": "fits"}]}';
    expect(judgedPrompts(ok, 2)).toEqual([
      { triggers: true, reason: "fits" },
      { triggers: false, reason: "Would not load it." },
    ]);
    expect(judgedPrompts('{"results": [{"n": 1, "load": true}]}', 2)).toBeNull();
    expect(
      judgedPrompts('{"results": [{"n": 1, "load": true}, {"n": 1, "load": false}]}', 2),
    ).toBeNull();
    expect(judgedPrompts('{"results": [{"n": 3, "load": true}]}', 1)).toBeNull();
    expect(judgedPrompts('{"results": [{"n": 1, "load": "yes"}]}', 1)).toBeNull();
  });
});
