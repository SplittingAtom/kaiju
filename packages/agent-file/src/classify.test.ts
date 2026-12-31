import { describe, expect, it } from "vitest";
import {
  BLANK_AGENT_POWERS,
  classifyAgentChange,
  type AgentChangeUniverse,
  type AgentPowerState,
} from "./classify.js";
import type { AgentFrontmatter } from "./schema.js";

const U: AgentChangeUniverse = {
  connectorTools: ["mcp__jira__search", "mcp__jira__create_issue", "mcp__github__list_prs"],
  defaultApprovalMode: "ask-on-write",
};

type Powers = Pick<AgentFrontmatter, "tools" | "connectors" | "approval_mode" | "codemode">;
const state = (frontmatter: Powers = {}, memory: AgentPowerState["memory"] = "all") => ({
  frontmatter,
  memory,
});
const allow = (list?: string[], extra: Powers = {}) =>
  state({ ...extra, ...(list ? { tools: { allow: list } } : {}) });
const deny = (list?: string[]) => state(list ? { tools: { deny: list } } : {});

const classify = (before: AgentPowerState, after: AgentPowerState, u = U) =>
  classifyAgentChange(before, after, u);

describe("classifyAgentChange: allowed tools (5.5 row 1)", () => {
  it("is unchanged for the same entries in another order", () => {
    const r = classify(allow(["read", "mcp__jira__search"]), allow(["mcp__jira__search", "read"]));
    expect(r.settings["tools.allow"].direction).toBe("unchanged");
    expect(r.widened).toBe(false);
  });

  it("narrows when the first entry is added to an empty list", () => {
    const r = classify(allow([]), allow(["mcp__jira__*"]));
    expect(r.settings["tools.allow"]).toMatchObject({ direction: "narrowed", granted: [] });
    const absent = classify(allow(undefined), allow(["read"]));
    expect(absent.settings["tools.allow"].direction).toBe("narrowed");
  });

  it("narrows when an entry is removed and nothing new is permitted", () => {
    const r = classify(allow(["read", "grep"]), allow(["read"]));
    expect(r.settings["tools.allow"]).toMatchObject({ direction: "narrowed", removed: ["grep"] });
  });

  it("widens when the permitted set grows over the universe", () => {
    const r = classify(
      allow(["mcp__jira__search"]),
      allow(["mcp__jira__search", "mcp__github__list_prs"]),
    );
    expect(r.settings["tools.allow"]).toMatchObject({
      direction: "widened",
      added: ["mcp__github__list_prs"],
      granted: ["mcp__github__list_prs"],
    });
    expect(r.widened).toBe(true);
  });

  it("does not count a named tool outside the universe (not Dangerous)", () => {
    const r = classify(
      allow(["mcp__jira__search"]),
      allow(["mcp__jira__search", "mcp__slack__post"]),
    );
    expect(r.settings["tools.allow"].direction).toBe("narrowed");
  });

  it("widens on a new wildcard no existing entry covers, whatever U holds", () => {
    const r = classify(allow(["mcp__jira__search"]), allow(["mcp__jira__search", "mcp__slack__*"]));
    expect(r.settings["tools.allow"].direction).toBe("widened");
  });

  it("does not widen on a wildcard an existing entry covers", () => {
    const r = classify(allow(["mcp__jira__*"]), allow(["mcp__jira__*", "mcp__jira__search*"]));
    expect(r.settings["tools.allow"].direction).toBe("narrowed");
  });

  it("widens when the list is emptied", () => {
    expect(classify(allow(["read"]), allow([])).settings["tools.allow"].direction).toBe("widened");
    expect(classify(allow(["read"]), allow(undefined)).settings["tools.allow"].direction).toBe(
      "widened",
    );
  });

  it("widens when the last built-in entry goes (built-ins are no longer limited)", () => {
    const r = classify(allow(["read", "mcp__jira__search"]), allow(["mcp__jira__search"]));
    expect(r.settings["tools.allow"].direction).toBe("widened");
    expect(r.settings["tools.allow"].granted).toContain("bash");
  });

  it("widens when a shorthand becomes the whole tool", () => {
    const r = classify(allow(["bash:ls *"]), allow(["bash"]));
    expect(r.settings["tools.allow"]).toMatchObject({ direction: "widened", granted: ["bash"] });
  });

  it("widens on a new uncovered shorthand of a partly permitted tool", () => {
    const r = classify(allow(["bash:ls *"]), allow(["bash:ls *", "bash:rm *"]));
    expect(r.settings["tools.allow"].direction).toBe("widened");
  });

  it("widens when a Dangerous agent's list gains a tool named one by one", () => {
    const before = allow(["read"], { approval_mode: "dangerous" });
    const after = allow(["read", "mcp__slack__post"], { approval_mode: "dangerous" });
    expect(classify(before, after).settings["tools.allow"].direction).toBe("widened");
  });
});

describe("classifyAgentChange: denied tools (row 2)", () => {
  it("narrows when an entry is added", () => {
    expect(classify(deny(["bash"]), deny(["bash", "write"])).settings["tools.deny"]).toMatchObject({
      direction: "narrowed",
      added: ["write"],
    });
  });

  it("widens when an entry is removed", () => {
    const r = classify(deny(["bash", "write"]), deny(["bash"]));
    expect(r.settings["tools.deny"]).toMatchObject({ direction: "widened", removed: ["write"] });
  });

  it("widens when an entry is edited to match less, narrows when it matches more", () => {
    expect(
      classify(deny(["bash:rm *"]), deny(["bash:rm -rf*"])).settings["tools.deny"].direction,
    ).toBe("widened");
    expect(
      classify(deny(["bash:rm -rf*"]), deny(["bash:rm *"])).settings["tools.deny"].direction,
    ).toBe("narrowed");
  });

  it("is unchanged when the list is the same", () => {
    expect(classify(deny(["bash"]), deny(["bash"])).settings["tools.deny"].direction).toBe(
      "unchanged",
    );
  });
});

describe("classifyAgentChange: connectors (row 3)", () => {
  const conn = (connectors?: Powers["connectors"]) =>
    state(connectors === undefined ? {} : { connectors });

  it("widens when a connector is added or the list becomes all", () => {
    expect(classify(conn(["jira"]), conn(["jira", "github"])).settings.connectors).toMatchObject({
      direction: "widened",
      added: ["github"],
    });
    expect(classify(conn(), conn(["jira"])).settings.connectors.direction).toBe("widened");
    expect(classify(conn(["jira"]), conn("all")).settings.connectors.direction).toBe("widened");
  });

  it("narrows when a connector is removed or all becomes a list", () => {
    expect(classify(conn(["jira", "github"]), conn(["jira"])).settings.connectors.direction).toBe(
      "narrowed",
    );
    expect(classify(conn("all"), conn(["jira"])).settings.connectors.direction).toBe("narrowed");
  });

  it("is unchanged for the same connectors", () => {
    expect(classify(conn("all"), conn("all")).settings.connectors.direction).toBe("unchanged");
    expect(classify(conn(["a", "b"]), conn(["b", "a"])).settings.connectors.direction).toBe(
      "unchanged",
    );
  });
});

describe("classifyAgentChange: approval mode (row 4)", () => {
  const mode = (approval_mode?: Powers["approval_mode"]) =>
    state(approval_mode === undefined ? {} : { approval_mode });

  it("widens on a looser mode and narrows on a stricter one", () => {
    expect(classify(mode("ask-all"), mode("ask-on-write")).settings.approval_mode).toMatchObject({
      direction: "widened",
      added: ["ask-on-write"],
      removed: ["ask-all"],
    });
    expect(classify(mode("ask-on-write"), mode("auto")).settings.approval_mode.direction).toBe(
      "widened",
    );
    expect(classify(mode("auto"), mode("ask-all")).settings.approval_mode.direction).toBe(
      "narrowed",
    );
  });

  it("resolves an absent mode to the team default in force", () => {
    for (const [def, after, expected] of [
      ["ask-on-write", "auto", "widened"],
      ["ask-on-write", "ask-on-write", "unchanged"],
      ["ask-on-write", "ask-all", "narrowed"],
      ["ask-all", "ask-on-write", "widened"],
      ["auto", "auto", "unchanged"],
      ["auto", "ask-on-write", "narrowed"],
    ] as const) {
      const r = classify(mode(), mode(after), { ...U, defaultApprovalMode: def });
      expect(r.settings.approval_mode.direction, `${def} → ${after}`).toBe(expected);
    }
  });

  it("widens on any change to dangerous and narrows on leaving it", () => {
    expect(classify(mode("auto"), mode("dangerous")).settings.approval_mode.direction).toBe(
      "widened",
    );
    expect(classify(mode("dangerous"), mode("ask-all")).settings.approval_mode.direction).toBe(
      "narrowed",
    );
  });
});

describe("classifyAgentChange: memory (row 5)", () => {
  it("widens on more memory and narrows on less", () => {
    expect(classify(state({}, "off"), state({}, "notes_only")).settings.memory.direction).toBe(
      "widened",
    );
    expect(classify(state({}, "notes_only"), state({}, "all")).settings.memory.direction).toBe(
      "widened",
    );
    expect(classify(state({}, "all"), state({}, "off")).settings.memory.direction).toBe("narrowed");
    expect(classify(state({}, "all"), state({}, "all")).settings.memory.direction).toBe(
      "unchanged",
    );
  });
});

describe("classifyAgentChange: codemode (KOBE-1076)", () => {
  it("widens when turned on, narrows when turned off; false is the same as absent", () => {
    const code = (codemode?: boolean) => state(codemode === undefined ? {} : { codemode });
    expect(classify(code(), code(true)).settings.codemode).toMatchObject({
      direction: "widened",
      added: ["on"],
      removed: ["off"],
    });
    expect(classify(code(true), code(false)).settings.codemode.direction).toBe("narrowed");
    expect(classify(code(), code(false)).settings.codemode.direction).toBe("unchanged");
    expect(classify(BLANK_AGENT_POWERS("ask-on-write"), code(true)).widened).toBe(true);
  });
});

describe("classifyAgentChange: the rest (row 6) and the baseline", () => {
  it("never widens on anything but the widening settings", () => {
    const r = classify(state({}), state({}));
    expect(r.widened).toBe(false);
    expect(Object.values(r.settings).every((s) => s.direction === "unchanged")).toBe(true);
  });

  it("compares a first publish with the blank agent", () => {
    const blank = BLANK_AGENT_POWERS("ask-on-write");
    expect(classify(blank, state({ approval_mode: "ask-on-write" })).widened).toBe(false);
    expect(classify(blank, state({ connectors: ["jira"] })).widened).toBe(true);
    expect(classify(blank, state({ tools: { allow: ["read"] } })).widened).toBe(false);
  });
});
