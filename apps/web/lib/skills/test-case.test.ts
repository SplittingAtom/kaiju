import { parseSkillEvalSuite } from "@kaiju/protocol/skill-evals";
import { describe, expect, it } from "vitest";
import { appendExchangeCase, caseFromExchange } from "./test-case";

/** KOBE-964 (SB-13): a test-chat exchange saved as an eval case. */
describe("test exchange to eval case", () => {
  it("proposes an id from the prompt, the trigger the test showed and a rubric from the reply", () => {
    const c = caseFromExchange({
      prompt: "Make the Q3 sales report, please!",
      answer: "Here is the Q3 report.\n| Region | Total |",
      triggered: true,
      taken: ["make-the-q3-sales-report-please"],
    });
    expect(c.id).toBe("make-the-q3-sales-report-please-2");
    expect(c.prompt).toBe("Make the Q3 sales report, please!");
    expect(c.triggers).toBe(true);
    expect(c.judge).toContain("Here is the Q3 report.");
    expect(c.judge.length).toBeLessThanOrEqual(2000);
  });

  it("appends the case to evals/cases.yaml as a suite that parses", () => {
    const text = appendExchangeCase(
      "cases:\n  - id: a\n    prompt: A\n    expect: {triggers: true}\n",
      {
        id: "q3",
        prompt: "Line one\nline two",
        triggers: false,
        judge: 'Says it can\'t help: "no".',
      },
    );
    const parsed = parseSkillEvalSuite(text ?? "");
    expect(parsed.ok, JSON.stringify(parsed)).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.suite.cases[1]).toMatchObject({
      id: "q3",
      prompt: "Line one\nline two",
      expect: { triggers: false, judge: 'Says it can\'t help: "no".' },
    });
    expect(
      appendExchangeCase("- a list\n", { id: "x", prompt: "p", triggers: true, judge: "" }),
    ).toBeNull();
  });

  it("leaves the judge out when the rubric is empty", () => {
    const text = appendExchangeCase(undefined, {
      id: "x",
      prompt: "p",
      triggers: true,
      judge: " ",
    });
    const parsed = parseSkillEvalSuite(text ?? "");
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.suite.cases[0]?.expect.judge).toBeUndefined();
  });
});
