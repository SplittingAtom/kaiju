import { describe, expect, it } from "vitest";
import { askUserResultSchema } from "@kaiju/protocol";
import type { Projection } from "./projection/types";
import {
  LATE_ANSWERS_LEAD,
  lateAnswersMessage,
  lateAnswersOf,
  parseLateAnswers,
} from "./late-answers";

/** Answer anyway (KOBE-1172, AU-E): the message that carries answers given after the wait. */
const ANSWERS = {
  region: { choice: "eu" },
  tables: { choices: ["a", "b"], other: "c_v2" },
  confirm: { value: true },
  note: { text: "line one\nline two ``` and fences" },
  extra: { skipped: true as const },
};

function projectionOf(...texts: string[]): Projection {
  return {
    items: texts.map((text, i) => ({
      parentId: null,
      deps: [],
      message: {
        id: `m${i}`,
        role: "user",
        content: text,
        metadata: { custom: { kind: "user", parentEntryId: null, text, pending: false } },
      },
    })),
    headId: null,
    nodeOfEntry: new Map(),
    lastEntryOfNode: new Map(),
    loaded: new Set(),
  };
}

describe("late answers message", () => {
  it("is one lead sentence and a JSON block in the §4 answered shape, naming the call", () => {
    const text = lateAnswersMessage("tc1", ANSWERS);
    expect(text.startsWith(`${LATE_ANSWERS_LEAD}\n\n\`\`\`json\n`)).toBe(true);
    expect(text.endsWith("\n```")).toBe(true);
    const json = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as {
      tool_call_id: string;
    };
    expect(json.tool_call_id).toBe("tc1");
    const { tool_call_id: _id, ...result } = json;
    expect(askUserResultSchema.parse(result)).toEqual({ status: "answered", answers: ANSWERS });
  });

  it("parses back to the call and its answers", () => {
    expect(parseLateAnswers(`${lateAnswersMessage("tc1", ANSWERS)}\n`)).toEqual({
      toolCallId: "tc1",
      answers: ANSWERS,
    });
  });

  it("ignores anything else: typed text, another shape, text around the block", () => {
    const message = lateAnswersMessage("tc1", ANSWERS);
    expect(parseLateAnswers("hello")).toBeUndefined();
    expect(parseLateAnswers(`${message}\nand more`)).toBeUndefined();
    expect(parseLateAnswers(`before\n${message}`)).toBeUndefined();
    expect(
      parseLateAnswers(`${LATE_ANSWERS_LEAD}\n\n\`\`\`json\n{"tool_call_id":"tc1"}\n\`\`\``),
    ).toBeUndefined();
    expect(
      parseLateAnswers(
        `${LATE_ANSWERS_LEAD}\n\n\`\`\`json\n{"tool_call_id":"tc1","status":"skipped"}\n\`\`\``,
      ),
    ).toBeUndefined();
    expect(parseLateAnswers(`${LATE_ANSWERS_LEAD}\n\n\`\`\`json\n{nope\n\`\`\``)).toBeUndefined();
  });

  it("finds the answers sent for one call in the thread's messages", () => {
    const projection = projectionOf(
      "first",
      lateAnswersMessage("tc0", { region: { choice: "us" } }),
      lateAnswersMessage("tc1", ANSWERS),
    );
    expect(lateAnswersOf(projection, "tc1")).toEqual(ANSWERS);
    expect(lateAnswersOf(projection, "tc9")).toBeUndefined();
    expect(lateAnswersOf(undefined, "tc1")).toBeUndefined();
  });
});

describe("a queued Answer anyway message", () => {
  it("is named by what it is in the queue row", async () => {
    const { chipText } = await import("../../components/chat/steering-queue");
    expect(chipText(lateAnswersMessage("tc1", ANSWERS))).toBe("Answers to the agent's questions");
    expect(chipText("plain words")).toBe("plain words");
  });
});
