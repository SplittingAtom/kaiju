import { describe, expect, it } from "vitest";
import { keepCodemodeActive } from "./activate.js";

function fakePi(active: string[]) {
  const handlers = new Map<string, () => unknown>();
  let sets = 0;
  return {
    api: {
      on: (event: string, handler: () => unknown) => handlers.set(event, handler),
      getActiveTools: () => [...active],
      setActiveTools: (names: string[]) => {
        sets += 1;
        active = names;
      },
    },
    fire: (event: string) => handlers.get(event)?.(),
    active: () => active,
    sets: () => sets,
  };
}

describe("keepCodemodeActive (KOBE-1076)", () => {
  it("does nothing while extensions load (Pi refuses the active-tools API then)", () => {
    const pi = fakePi(["read"]);
    keepCodemodeActive(pi.api);
    expect(pi.sets()).toBe(0);
  });

  it.each(["session_start", "input", "before_agent_start"])("adds it once on %s", (event) => {
    const pi = fakePi(["read"]);
    keepCodemodeActive(pi.api);
    pi.fire(event);
    pi.fire(event);
    expect(pi.active()).toEqual(["read", "codemode"]);
    expect(pi.sets()).toBe(1);
  });
});
