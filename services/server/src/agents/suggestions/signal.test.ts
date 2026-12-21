import { describe, expect, it } from "vitest";
import {
  covered,
  findRepeatedSetup,
  namesIt,
  offerText,
  tagFingerprint,
  type SuggestionItem,
  type SuggestionName,
} from "./signal.js";

const item = (
  id: string,
  statement: string,
  threadId: string | null,
  over: Partial<SuggestionItem> = {},
): SuggestionItem => ({
  id,
  kind: "preference",
  tags: ["reports", "Weekly"],
  statement,
  threadId,
  ...over,
});

const NAMES: readonly SuggestionName[] = [
  { name: "sales-report", kind: "skill" },
  { name: "jira", kind: "connector" },
  { name: "create_issue", kind: "tool" },
];

/** Three tagged preferences naming sales-report, from two conversations. */
const REPEATED: readonly [SuggestionItem, SuggestionItem, SuggestionItem] = [
  item("a", "Run sales-report with EUR totals", "t1"),
  item("b", "sales_report: group by region", "t1"),
  item("c", "Always attach the sales-report chart", "t2"),
];

describe("tagFingerprint", () => {
  it("ignores case, order, blanks and repeats; null without tags", () => {
    expect(tagFingerprint(["B", "a", "b"])).toBe(tagFingerprint(["a", "b"]));
    expect(tagFingerprint(["a"])).not.toBe(tagFingerprint(["a", "b"]));
    expect(tagFingerprint([])).toBeNull();
    expect(tagFingerprint([" "])).toBeNull();
  });
});

describe("namesIt", () => {
  it("matches whole names only, with - and _ alike and case ignored", () => {
    expect(namesIt("Use JIRA for bugs", "jira")).toBe(true);
    expect(namesIt("use sales_report", "sales-report")).toBe(true);
    expect(namesIt("jirafication", "jira")).toBe(false);
    expect(namesIt("the jira_cloud one", "jira")).toBe(false);
    expect(namesIt("go", "go")).toBe(false);
  });
});

describe("findRepeatedSetup", () => {
  it("finds three tagged memories in two conversations naming one skill", () => {
    expect(findRepeatedSetup(REPEATED, NAMES, [])).toEqual({
      topic: "sales-report",
      topicKind: "skill",
      itemIds: ["a", "b", "c"],
      conversations: 2,
    });
  });

  it("needs three memories", () => {
    expect(findRepeatedSetup(REPEATED.slice(1), NAMES, [])).toBeNull();
  });

  it("needs two conversations (My memory saves have none)", () => {
    const one = REPEATED.map((i) => ({ ...i, threadId: "t1" }));
    expect(findRepeatedSetup(one, NAMES, [])).toBeNull();
    const none = REPEATED.map((i, n) => ({ ...i, threadId: n === 0 ? "t1" : null }));
    expect(findRepeatedSetup(none, NAMES, [])).toBeNull();
  });

  it("needs the same tag fingerprint; untagged memories never group", () => {
    const split = [...REPEATED.slice(0, 2), { ...REPEATED[2], tags: ["other"] }];
    expect(findRepeatedSetup(split, NAMES, [])).toBeNull();
    expect(
      findRepeatedSetup(
        REPEATED.map((i) => ({ ...i, tags: [] })),
        NAMES,
        [],
      ),
    ).toBeNull();
    const reordered = [...REPEATED.slice(0, 2), { ...REPEATED[2], tags: ["weekly", "REPORTS"] }];
    expect(findRepeatedSetup(reordered, NAMES, [])?.itemIds).toHaveLength(3);
  });

  it("counts only preferences and conventions", () => {
    const facts = REPEATED.map((i, n) => (n === 0 ? { ...i, kind: "fact" } : i));
    expect(findRepeatedSetup(facts, NAMES, [])).toBeNull();
    const conventions = REPEATED.map((i) => ({ ...i, kind: "convention" }));
    expect(findRepeatedSetup(conventions, NAMES, [])).not.toBeNull();
  });

  it("needs a name the member can use", () => {
    expect(findRepeatedSetup(REPEATED, [{ name: "jira", kind: "connector" }], [])).toBeNull();
  });

  it("skips a setup an agent the member owns already covers", () => {
    const agent = { skills: ["sales_report"], connectors: [], tools: [] };
    expect(findRepeatedSetup(REPEATED, NAMES, [agent])).toBeNull();
  });

  it("picks the group with the most memories", () => {
    const jira = [
      item("j1", "file bugs in jira", "t3", { tags: ["bugs"] }),
      item("j2", "jira priority high", "t4", { tags: ["bugs"] }),
      item("j3", "jira: label with team", "t4", { tags: ["bugs"] }),
      item("j4", "jira watchers: me", "t5", { tags: ["bugs"] }),
    ];
    expect(findRepeatedSetup([...REPEATED, ...jira], NAMES, [])?.topic).toBe("jira");
  });
});

describe("covered", () => {
  it("matches skills, connectors (also by their tools) and tools", () => {
    const agent = { skills: [], connectors: [], tools: ["mcp__jira__create_issue"] };
    expect(covered({ name: "jira", kind: "connector" }, [agent])).toBe(true);
    expect(covered({ name: "create-issue", kind: "tool" }, [agent])).toBe(true);
    expect(covered({ name: "jira", kind: "skill" }, [agent])).toBe(false);
  });
});

describe("offerText", () => {
  it("names the topic only", () => {
    expect(offerText("jira")).toBe("You set up jira the same way often. Build an agent for it?");
  });
});
