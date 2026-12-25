import { describe, expect, it } from "vitest";
import { HIDDEN_TOOLS_ENV, hiddenToolsFrom, applyHiddenTools } from "./hidden-tools.js";

function fakePi(active: string[]) {
  const handlers: (() => unknown)[] = [];
  const events: string[] = [];
  const state = { active: [...active] };
  return {
    state,
    handlers,
    events,
    pi: {
      on: (event: string, handler: () => unknown) => {
        events.push(event);
        handlers.push(handler);
      },
      getActiveTools: () => [...state.active],
      setActiveTools: (names: string[]) => {
        state.active = [...names];
      },
    },
  };
}

describe("hidden tools (KOBE-776)", () => {
  it("reads the variable once, removes it and ignores malformed names", () => {
    const env: Record<string, string | undefined> = { [HIDDEN_TOOLS_ENV]: "write,edit,Bad Name" };
    expect([...hiddenToolsFrom(env)]).toEqual(["write", "edit"]);
    expect(env).not.toHaveProperty(HIDDEN_TOOLS_ENV);
    expect(hiddenToolsFrom({}).size).toBe(0);
  });

  it("removes them from Pi's active tools at session start and before every prompt and turn", () => {
    const f = fakePi(["read", "bash", "write", "edit"]);
    applyHiddenTools(f.pi, new Set(["write", "edit"]));
    // Not while loading (KOBE-1121: Pi 1.10 throws there): on its events only.
    expect(f.state.active).toEqual(["read", "bash", "write", "edit"]);
    expect(f.events).toEqual(["session_start", "input", "before_agent_start", "turn_start"]);
    f.handlers[0]?.();
    expect(f.state.active).toEqual(["read", "bash"]);
    f.state.active = [...f.state.active, "write", "remember"]; // another hook re-adds one
    for (const h of f.handlers) h();
    expect(f.state.active).toEqual(["read", "bash", "remember"]);
  });

  it("does nothing without hidden tools or without Pi's active-tools API", () => {
    const f = fakePi(["read", "write"]);
    applyHiddenTools(f.pi, new Set());
    expect(f.handlers).toHaveLength(0);
    expect(() => applyHiddenTools({ on: () => undefined }, new Set(["write"]))).not.toThrow();
  });
});
