import { describe, expect, it } from "vitest";
import type { ProjectSaveChange } from "@kaiju/protocol";
import type { Whereabouts } from "./file-versions.js";
import { applyChanges, contradiction, EMPTY_SHA256, missingFiles } from "./save-changes.js";
import type { TreeFile } from "./tree.js";

/** Few paths and contents, so that random saves meet twins, swaps, chains and each other. */
const PATHS = ["a", "b", "c", "d/x", "d/.keep"];
const CONTENTS = ["1", "2", EMPTY_SHA256];

const file = (path: string, sha256: string): TreeFile => ({
  path,
  sha256,
  size: 1,
  blobRef: sha256,
  mime: "text/plain",
  executable: false,
});
type Files = Map<string, TreeFile>;
const shas = (t: ReadonlyMap<string, { sha256: string }>) =>
  Object.fromEntries([...t].map(([p, f]) => [p, f.sha256]).sort());

/** A small seeded generator: a failure repeats, and names its seed. */
function random(seed: number) {
  let s = seed;
  const next = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s >>> 8) / 2 ** 24;
  };
  return {
    chance: (p: number) => next() < p,
    pick: <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)] as T,
  };
}
type Random = ReturnType<typeof random>;

/** A save that mostly names what is there, and the content of its puts by path. */
function randomSave(r: Random, now: Files) {
  const contents = new Map<string, string>();
  const changes: ProjectSaveChange[] = [];
  const base = (path: string) =>
    (r.chance(0.9) ? now.get(path)?.sha256 : undefined) ?? r.pick(CONTENTS);
  for (let i = r.pick([1, 2, 2, 3, 3, 4]); i > 0; i--) {
    const path = r.pick(PATHS);
    const op = r.pick(["put", "move", "move", "delete", "new_folder"] as const);
    if (op === "put") {
      contents.set(path, r.pick(CONTENTS));
      const content = { from: "workspace_file" as const, path };
      changes.push({ op, path, base_sha256: now.has(path) ? base(path) : null, content });
    } else if (op === "move") {
      const to = r.pick(PATHS);
      const there = now.get(to)?.sha256;
      const replaces = there !== undefined && r.chance(0.5) ? { replaces_sha256: there } : {};
      changes.push({ op, path, base_sha256: base(path), to, ...replaces });
    } else if (op === "delete") changes.push({ op, path, base_sha256: base(path) });
    else changes.push({ op, path: "d" });
  }
  return { changes, contents };
}

/** Files with the history `whereabouts` reads: the content each path last had, and where it went. */
class Project {
  files: Files = new Map();
  readonly went = new Map<string, Whereabouts>();

  save({ changes, contents }: ReturnType<typeof randomSave>) {
    const known = new Map(
      missingFiles(this.files, changes).flatMap((p) => {
        const w = this.went.get(p);
        return w ? [[p, w] as const] : [];
      }),
    );
    const done = applyChanges(
      this.files,
      changes,
      (path) => ({ sha256: contents.get(path) ?? "", size: 1, executable: false }),
      known,
    );
    if (done.conflicts.length > 0) return done;
    const before = this.files;
    this.files = new Map([...done.next].map(([p, f]) => [p, file(p, f.sha256)]));
    for (const [path, { sha256 }] of before) {
      if (this.files.has(path)) continue;
      const to = [...this.files.values()].find(
        (f) => f.sha256 === sha256 && before.get(f.path)?.sha256 !== sha256,
      );
      this.went.set(path, to === undefined ? {} : { movedTo: to.path });
    }
    return done;
  }
}

/** What an accepted save promises about the paths it names. */
function expectPromise(
  files: ReadonlyMap<string, { sha256: string }>,
  { changes, contents }: ReturnType<typeof randomSave>,
  why: string,
) {
  const written = new Map<string, string>();
  for (const c of changes) {
    if (c.op === "put") written.set(c.path, contents.get(c.path) ?? "");
    if (c.op === "move") written.set(c.to, c.base_sha256);
    if (c.op === "new_folder") {
      written.set(`${c.path}/.keep`, files.get(`${c.path}/.keep`)?.sha256 ?? "a placeholder");
    }
  }
  for (const c of changes) {
    if ((c.op === "delete" || c.op === "move") && !written.has(c.path)) {
      expect(files.has(c.path), why).toBe(false);
    }
  }
  for (const [path, sha256] of written) expect(files.get(path)?.sha256, why).toBe(sha256);
}

describe("direct saves as a whole (KOBE-1202)", () => {
  it("random saves: accepted ones leave what they say, and repeating one changes nothing", () => {
    let repeated = 0;
    let interrupted = 0;
    for (let seed = 1; seed <= 30_000; seed++) {
      const r = random(seed);
      const project = new Project();
      for (const p of PATHS) if (r.chance(0.6)) project.files.set(p, file(p, r.pick(CONTENTS)));
      const save = randomSave(r, project.files);
      if (contradiction(save.changes) !== undefined) continue;
      const before = shas(project.files);
      const why = `seed ${seed}: ${JSON.stringify([before, save.changes, [...save.contents]])}`;
      if (project.save(save).conflicts.length > 0) {
        expect(shas(project.files), why).toEqual(before);
        continue;
      }
      expectPromise(project.files, save, why);
      const after = shas(project.files);
      const again = project.save(save);
      expect(again.conflicts, why).toEqual([]);
      expect(shas(project.files), why).toEqual(after);
      repeated++;
      // Someone else saves in between: the repeat is refused, or still leaves what it says.
      const other = randomSave(r, project.files);
      if (contradiction(other.changes) !== undefined) continue;
      if (project.save(other).conflicts.length > 0) continue;
      const late = project.save(save);
      if (late.conflicts.length === 0) {
        expectPromise(project.files, save, `${why} then ${JSON.stringify(other.changes)}`);
      }
      interrupted++;
    }
    expect(repeated).toBeGreaterThan(5_000);
    expect(interrupted).toBeGreaterThan(1_000);
  });

  it("never hides where a file went: a missing source is done only if deleted or moved here", () => {
    const now: Files = new Map([["b", file("b", "1")]]);
    const move: ProjectSaveChange = { op: "move", path: "a", base_sha256: "1", to: "b" };
    const more: ProjectSaveChange = { op: "new_folder", path: "d" };
    const none = () => ({ sha256: "", size: 0, executable: false });
    const conflicts = (changes: ProjectSaveChange[], went: Whereabouts | undefined) =>
      applyChanges(now, changes, none, new Map(went ? [["a", went]] : [])).conflicts;
    for (const changes of [[move], [move, more]]) {
      expect(conflicts(changes, {})).toEqual([]);
      expect(conflicts(changes, { movedTo: "b" })).toEqual([]);
      expect(conflicts(changes, { movedTo: "c" })).toEqual([
        { path: "a", reason: "deleted", moved_to: "c" },
      ]);
      expect(conflicts(changes, undefined)).toEqual([{ path: "a", reason: "deleted" }]);
    }
  });

  it("a new folder's placeholder is a file of the save like any other", () => {
    const content = { from: "workspace_file" as const, path: "x" };
    expect(
      contradiction([
        { op: "new_folder", path: "d" },
        { op: "put", path: "d/.keep", base_sha256: null, content },
      ]),
    ).toBe("d/.keep");
  });
});
