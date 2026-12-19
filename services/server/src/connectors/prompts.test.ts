import { describe, expect, it } from "vitest";
import { applyPromptDrift, livePrompts, type StoredPrompt } from "./prompts.js";

/** KOBE-988: the pin and drift table of connector prompts (prompts.ts). */
const def = (name: string, description = "d") => ({ name, description, arguments: [] });
const live = (entries: unknown[], truncated = false) => livePrompts(entries, 0, truncated);
const hashOf = (name: string, description = "d") => {
  const p = live([def(name, description)]).prompts[0];
  if (!p) throw new Error("unexpected");
  return p.hash;
};
const row = (
  name: string,
  state: StoredPrompt["state"],
  description = "d",
  proposed: StoredPrompt["proposed"] = null,
): StoredPrompt => ({
  id: `id-${name}`,
  name,
  pinnedHash: hashOf(name, description),
  state,
  proposed,
});

describe("livePrompts", () => {
  it("pins valid entries and counts malformed and duplicate ones", () => {
    const l = livePrompts([def("a"), def("a"), { name: "bad name" }, def("b")], 2, false);
    expect(l.prompts.map((p) => p.definition.name)).toEqual(["a", "b"]);
    expect(l.invalid).toBe(4);
  });
});

describe("applyPromptDrift", () => {
  it("adds new prompts as proposed", () => {
    const d = applyPromptDrift([], live([def("a")]));
    expect(d.added).toEqual(["a"]);
    expect(d.writes).toEqual([
      { kind: "insert", live: expect.objectContaining({ hash: hashOf("a") }) },
    ]);
  });

  it("leaves an unchanged prompt alone", () => {
    const d = applyPromptDrift([row("a", "approved")], live([def("a")]));
    expect(d).toMatchObject({ changed: [], added: [], removed: [] });
    expect(d.writes).toEqual([{ kind: "seen", id: "id-a" }]);
  });

  it("holds a changed approved prompt as drifted with the live definition", () => {
    const d = applyPromptDrift([row("a", "approved")], live([def("a", "new")]));
    expect(d.changed).toEqual(["a"]);
    expect(d.writes[0]).toMatchObject({
      kind: "update",
      state: "drifted",
      proposed: { hash: hashOf("a", "new"), definition: def("a", "new") },
    });
  });

  it("returns a drifted prompt to approved silently when the live one is the approved again", () => {
    const drifted = row("a", "drifted", "d", {
      definition: def("a", "new"),
      hash: hashOf("a", "new"),
    });
    const d = applyPromptDrift([drifted], live([def("a")]));
    expect(d.changed).toEqual([]);
    expect(d.writes[0]).toMatchObject({ kind: "update", state: "approved", proposed: null });
  });

  it("keeps a drifted prompt whose proposal is unchanged, and replaces a newer one", () => {
    const drifted = row("a", "drifted", "d", {
      definition: def("a", "new"),
      hash: hashOf("a", "new"),
    });
    expect(applyPromptDrift([drifted], live([def("a", "new")])).writes[0]).toEqual({
      kind: "seen",
      id: "id-a",
    });
    const d = applyPromptDrift([drifted], live([def("a", "newer")]));
    expect(d.changed).toEqual(["a"]);
    expect(d.writes[0]).toMatchObject({
      state: "drifted",
      proposed: { hash: hashOf("a", "newer") },
    });
  });

  it("proposes a changed proposed or rejected prompt again with its new definition", () => {
    for (const state of ["proposed", "rejected"] as const) {
      const d = applyPromptDrift([row("a", state)], live([def("a", "new")]));
      expect(d.changed).toEqual(["a"]);
      expect(d.writes[0]).toMatchObject({
        kind: "update",
        state: "proposed",
        definition: { hash: hashOf("a", "new") },
      });
    }
  });

  it("removes prompts missing from a full listing, never from a cut one", () => {
    expect(applyPromptDrift([row("a", "approved")], live([])).removed).toEqual(["a"]);
    expect(applyPromptDrift([row("a", "approved")], live([], true)).removed).toEqual([]);
  });
});
