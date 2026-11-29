import { describe, expect, it } from "vitest";
import { MAX_KEPT_KEYS, advanceSweep, initialObjects, parseProgress } from "./progress.js";
import { inRoot, teamRoots } from "./object-storage.js";

const TEAM = "0b7c1f2e-3d4a-4b5c-8d6e-7f8091a2b3c4";

describe("object storage step: prefixes (KOBE-794)", () => {
  it("are the two team prefixes inside the configured prefix, each ending in a slash", () => {
    expect(teamRoots("", TEAM)).toEqual([`teams/${TEAM}/`, `skills/teams/${TEAM}/`]);
    expect(teamRoots("kaiju/", TEAM)).toEqual([
      `kaiju/teams/${TEAM}/`,
      `kaiju/skills/teams/${TEAM}/`,
    ]);
  });

  it("refuse a team id that is not a UUID (a crafted id can't widen the listing)", () => {
    expect(() => teamRoots("", "")).toThrow();
    expect(() => teamRoots("", `${TEAM}/..`)).toThrow();
    expect(() => teamRoots("", TEAM.slice(0, 30))).toThrow();
  });

  it("match only keys below the exact prefix, without empty or dot segments", () => {
    const [root] = teamRoots("kaiju/", TEAM);
    expect(inRoot(root, `${root}threads/x/entries/abc`)).toBe(true);
    expect(inRoot(root, `kaiju/teams/${TEAM}`)).toBe(false);
    expect(inRoot(root, `kaiju/teams/${TEAM}x/a`)).toBe(false);
    expect(inRoot(root, `teams/${TEAM}/a`)).toBe(false);
    expect(inRoot(root, `${root}a//b`)).toBe(false);
    expect(inRoot(root, `${root}../other/a`)).toBe(false);
  });
});

describe("object storage step: sweep progress (KOBE-794)", () => {
  const sweep = { ...initialObjects(), phase: "sweep" as const };

  it("pages through the first prefix, then the second", () => {
    const a = advanceSweep(sweep, { deleted: 100, kept: [], next: "c1" });
    expect(a).toMatchObject({ root: 0, cursor: "c1", deleted: 100, passDeleted: 100 });
    const b = advanceSweep(a, { deleted: 3, kept: [], next: undefined });
    expect(b).toMatchObject({ root: 1, cursor: null, deleted: 103, phase: "sweep" });
  });

  it("starts another pass while a pass deleted anything, and finishes on a pass that deleted nothing", () => {
    const second = advanceSweep(
      { ...sweep, root: 1, passDeleted: 5, passKept: 1, keptKeys: ["k"] },
      { deleted: 0, kept: [], next: undefined },
    );
    expect(second).toMatchObject({
      phase: "sweep",
      root: 0,
      cursor: null,
      pass: 1,
      passDeleted: 0,
      passKept: 0,
      keptKeys: [],
    });
    const first = advanceSweep(second, { deleted: 0, kept: ["a"], next: undefined });
    const done = advanceSweep(first, { deleted: 0, kept: ["b"], next: undefined });
    expect(done).toMatchObject({ phase: "finish", kept: 2, keptKeys: ["a", "b"], pass: 1 });
  });

  it("keeps a bounded sample of kept keys and the exact count", () => {
    const many = Array.from({ length: MAX_KEPT_KEYS + 5 }, (_, i) => `k${i}`);
    const o = advanceSweep({ ...sweep, root: 1 }, { deleted: 0, kept: many, next: undefined });
    expect(o.kept).toBe(MAX_KEPT_KEYS + 5);
    expect(o.keptKeys).toHaveLength(MAX_KEPT_KEYS);
  });

  it("is stored in deletion_progress (older rows without it still parse)", () => {
    const old = parseProgress({
      unit: "step:object-storage",
      rows: {},
      failures: 0,
      nextAttemptAt: null,
      lastError: null,
      halted: null,
      haltedAt: null,
      waiting: null,
    });
    expect(old.unit).toBe("step:object-storage");
    expect(old.objects).toBeNull();
    const withObjects = parseProgress({ ...old, objects: { ...sweep, cursor: "x" } });
    expect(withObjects.objects).toMatchObject({ phase: "sweep", cursor: "x", drafts: 0 });
  });
});
