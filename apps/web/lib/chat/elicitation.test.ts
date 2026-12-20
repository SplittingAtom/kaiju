import type { ElicitationField, KaijuEventPayload } from "@kaiju/protocol";
import { describe, expect, it } from "vitest";
import { formContent, initialValues, outcomeText } from "./elicitation";

type Resolved = KaijuEventPayload<"elicitation.resolved">;

const FIELDS: readonly ElicitationField[] = [
  { name: "summary", kind: "text", required: true, min_length: 3 },
  { name: "note", kind: "text", required: false },
  { name: "count", kind: "integer", required: false, minimum: 1, maximum: 5 },
  { name: "urgent", kind: "boolean", required: false, default: true },
  {
    name: "tags",
    kind: "multiselect",
    required: true,
    min_items: 1,
    options: [
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ],
  },
];

function resolved(overrides: Partial<Resolved>): Resolved {
  return {
    elicitation_id: "00000000-0000-4000-8000-000000000001",
    tool_call_id: "tc1",
    tool: "mcp__jira__x",
    connector: "jira",
    action: "decline",
    by: "member",
    ...overrides,
  };
}

describe("formContent", () => {
  it("builds the answer, omitting empty optional fields", () => {
    const values = { ...initialValues(FIELDS), summary: "Hello", tags: ["b"] };
    expect(formContent(FIELDS, values)).toEqual({
      ok: true,
      content: { summary: "Hello", urgent: true, tags: ["b"] },
    });
  });

  it("parses numbers and checks bounds", () => {
    const base = { ...initialValues(FIELDS), summary: "Hello", tags: ["a"] };
    expect(formContent(FIELDS, { ...base, count: "3" })).toMatchObject({
      ok: true,
      content: { count: 3 },
    });
    expect(formContent(FIELDS, { ...base, count: "9" })).toEqual({
      ok: false,
      message: "count: at most 5.",
    });
    expect(formContent(FIELDS, { ...base, count: "2.5" })).toEqual({
      ok: false,
      message: "count: enter a whole number.",
    });
  });

  it("refuses missing required fields and too short text", () => {
    const base = initialValues(FIELDS);
    expect(formContent(FIELDS, base)).toEqual({ ok: false, message: "summary: required." });
    expect(formContent(FIELDS, { ...base, summary: "Hi" })).toEqual({
      ok: false,
      message: "summary: at least 3 characters.",
    });
    expect(formContent(FIELDS, { ...base, summary: "Hello" })).toEqual({
      ok: false,
      message: "tags: required.",
    });
  });
});

describe("outcomeText", () => {
  it("says who answered and how", () => {
    expect(outcomeText(resolved({ action: "accept" }), false)).toBe("You accepted.");
    expect(outcomeText(resolved({ action: "decline" }), false)).toBe("You declined.");
    expect(outcomeText(resolved({ action: "cancel" }), false)).toBe("You cancelled.");
    expect(outcomeText(resolved({ by: "timeout" }), false)).toBe(
      "Declined: no answer within the time limit.",
    );
    expect(outcomeText(resolved({ by: "run_ended", action: "cancel" }), false)).toBe(
      "Cancelled: the run or the tool call ended first.",
    );
    expect(
      outcomeText(resolved({ by: "rule", action: "accept", reason: "remembered_approval" }), false),
    ).toBe("Accepted by your remembered approval.");
    expect(
      outcomeText(resolved({ by: "rule", action: "accept", reason: "allow_rule" }), false),
    ).toBe("Accepted by a team allow rule.");
  });

  it("explains Kaiju's refusals", () => {
    expect(outcomeText(resolved({ by: "kaiju", reason: "secret_fields" }), false)).toBe(
      "jira asked for a password or other secret. Kaiju declined: connectors should use their own sign-in, or ask on a page of their own.",
    );
    expect(outcomeText(resolved({ by: "kaiju", reason: "url_not_allowed" }), false)).toMatch(
      /^jira asked you to open a page Kaiju does not allow/,
    );
  });

  it("names the owner for a reader", () => {
    expect(outcomeText(resolved({ action: "accept" }), true)).toBe(
      "The conversation's owner accepted.",
    );
  });
});
