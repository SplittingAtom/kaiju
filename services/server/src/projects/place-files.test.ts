import { describe, expect, it, vi } from "vitest";
import type { AddChoice } from "@kaiju/protocol";
import { placeFiles } from "./add-from-my-files.js";

/** Which name each dropped file gets, and which names are taken (KOBE-1206). `sha` is the content. */
const at = (
  source: string,
  sha256 = `new:${source}`,
  rel = source.slice(source.indexOf("/") + 1),
) => ({
  source,
  rel,
  sha256,
});
const there = (...paths: string[]) => new Map(paths.map((p) => [p, `old:${p}`]));
const place = (
  now: ReadonlyMap<string, string>,
  sources: readonly ReturnType<typeof at>[],
  folder = "",
  choices: readonly AddChoice[] = [],
) => {
  const r = placeFiles(now, sources, folder, choices);
  if ("status" in r) return r;
  return {
    to: Object.fromEntries(r.placed.map((p) => [p.source, p.path])),
    base: r.placed.map((p) => p.change.base_sha256),
    taken: r.taken,
  };
};

describe("names", () => {
  it("puts files and folders in the folder they are dropped on", () => {
    expect(place(there("team/x.md"), [at("m/a.md"), at("m/d/b.md")], "team")).toEqual({
      to: { "m/a.md": "team/a.md", "m/d/b.md": "team/d/b.md" },
      base: [null, null],
      taken: [],
    });
    expect(place(there("x.md"), [at("m/a.md")], "team")).toMatchObject({ error: "folder_gone" });
  });

  it("lists every taken name with the version there and an unused name", () => {
    const now = there("a.md", "a-2.md", "d/b.md");
    expect(place(now, [at("m/a.md"), at("m/a-3.md"), at("m/d/b.md"), at("m/c.md")])).toMatchObject({
      to: { "m/a-3.md": "a-3.md", "m/c.md": "c.md" },
      taken: [
        { source: "m/a.md", path: "a.md", suggestion: "a-4.md", current_sha256: "old:a.md" },
        { source: "m/d/b.md", path: "d/b.md", suggestion: "b-2.md", current_sha256: "old:d/b.md" },
      ],
    });
  });

  it("does not ask about a file that is there already with the same content", () => {
    expect(place(there("a.md"), [at("m/a.md", "old:a.md")])).toMatchObject({
      to: { "m/a.md": "a.md" },
      base: ["old:a.md"],
      taken: [],
    });
  });

  it("takes a choice per file, and asks again only where it no longer holds", () => {
    const now = there("a.md", "b.md", "c.md", "c-2.md");
    const choices: AddChoice[] = [
      { source: "m/a.md", overwrite_sha256: "old:a.md" },
      { source: "m/b.md", overwrite_sha256: "older" },
      { source: "m/c.md", name: "c-2.md" },
    ];
    expect(place(now, [at("m/a.md"), at("m/b.md"), at("m/c.md")], "", choices)).toMatchObject({
      to: { "m/a.md": "a.md" },
      base: ["old:a.md"],
      taken: [
        { source: "m/b.md", path: "b.md", current_sha256: "old:b.md" },
        { source: "m/c.md", path: "c-2.md", suggestion: "c-2-2.md", current_sha256: "old:c-2.md" },
      ],
    });
  });

  it("takes names that differ in capitals or in how an accent is encoded as the same", () => {
    const nfc = "r\u00e9sum\u00e9.md";
    const nfd = nfc.normalize("NFD");
    const now = there("Plan.md", nfc, "Docs/x.md");
    expect(place(now, [at("m/plan.md"), at(`m/${nfd}`), at("m/docs/y.md")])).toMatchObject({
      to: { "m/docs/y.md": "Docs/y.md" },
      taken: [
        { path: "Plan.md", current_sha256: "old:Plan.md" },
        { path: nfc, current_sha256: `old:${nfc}` },
      ],
    });
  });

  it("never puts two names that look the same side by side", () => {
    // Two files of one drop, in different folders of My files or in one.
    expect(place(there("x.md"), [at("k2/a.md"), at("k3/A.md")])).toMatchObject({
      to: { "k2/a.md": "a.md" },
      taken: [{ source: "k3/A.md", path: "A.md", suggestion: "A-2.md" }],
    });
    // A file and a folder, whichever is there or comes first, and a chosen name.
    expect(place(there("docs/x.md"), [at("m/Docs")])).toMatchObject({
      taken: [{ path: "Docs", suggestion: "Docs-2" }],
    });
    expect(place(there("x.md"), [at("m/Docs"), at("n/docs/a.md")])).toMatchObject({
      to: { "n/docs/a.md": "docs/a.md" },
      taken: [{ source: "m/Docs", suggestion: "Docs-2" }],
    });
    expect(place(there("Docs"), [at("m/docs/a.md")])).toMatchObject({
      error: "path_clash",
      path: "Docs",
    });
    expect(
      place(there("x/b.md", "a.md"), [at("m/a.md")], "", [{ source: "m/a.md", name: "X" }]),
    ).toMatchObject({ taken: [{ path: "X", suggestion: "X-2" }] });
    // Two folders become one.
    expect(place(there("x.md"), [at("k2/docs/a.md"), at("k3/Docs/b.md")])).toMatchObject({
      to: { "k2/docs/a.md": "docs/a.md", "k3/Docs/b.md": "docs/b.md" },
    });
    // Two that are there already can each be overwritten.
    const both = [at("m/a.md"), at("m/A.md")];
    expect(
      place(there("a.md", "A.md"), both, "", [
        { source: "m/a.md", overwrite_sha256: "old:a.md" },
        { source: "m/A.md", overwrite_sha256: "old:A.md" },
      ]),
    ).toMatchObject({ to: { "m/a.md": "a.md", "m/A.md": "A.md" }, taken: [] });
  });

  it("finds free names for many files of one name without counting from 2 each time", () => {
    const now = there("a.md", ...Array.from({ length: 999 }, (_, n) => `a-${n + 2}.md`));
    const normalize = vi.spyOn(String.prototype, "normalize");
    const r = place(
      now,
      Array.from({ length: 100 }, (_, n) => at(`k${n}/a.md`)),
    );
    const calls = normalize.mock.calls.length;
    normalize.mockRestore();
    const names = "taken" in r ? r.taken.map((t) => t.suggestion) : [];
    expect([names.length, names[0], names[99]]).toEqual([100, "a-1001.md", "a-1100.md"]);
    expect(calls).toBeLessThan(10_000); // one by one: over 100,000
  });

  it("asks for a new name for the second of two files of one name, and for a folder's name", () => {
    const two = [at("m/a.md"), at("n/a.md"), at("m/docs")];
    const r = place(there("docs/x.md"), two);
    expect(r).toMatchObject({
      to: { "m/a.md": "a.md" },
      taken: [
        { source: "n/a.md", path: "a.md", suggestion: "a-2.md" },
        { source: "m/docs", path: "docs", suggestion: "docs-2" },
      ],
    });
    expect(JSON.stringify(r)).not.toContain("current");
    // There is nothing to overwrite there.
    expect(
      place(there("docs/x.md"), [at("m/docs")], "", [{ source: "m/docs", overwrite_sha256: "x" }]),
    ).toMatchObject({ taken: [{ path: "docs" }] });
  });

  it("takes files into a folder that is there next to a file that looks like it", () => {
    const now = there("Docs", "docs/x.md");
    expect(place(now, [at("m/a.md")], "docs")).toMatchObject({ to: { "m/a.md": "docs/a.md" } });
    expect(place(now, [at("m/docs/a.md")])).toMatchObject({ to: { "m/docs/a.md": "docs/a.md" } });
  });

  it("refuses a folder with the name of a file there, and Kaiju's own names", () => {
    expect(place(there("docs"), [at("m/docs/a.md")])).toMatchObject({
      error: "path_clash",
      path: "docs",
    });
    expect(
      place(there("a.md"), [at("m/a.md")], "", [{ source: "m/a.md", name: ".kaiju" }]),
    ).toMatchObject({ error: "invalid_path" });
  });
});
