// @vitest-environment node
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

/** KOBE-616 (ac-5): the generator writes the typed module, or fails the build with the reasons. */
const SCRIPT = fileURLToPath(new URL("../scripts/generate-guide.mjs", import.meta.url));
let dir = "";

function run(files: Record<string, string>, notes?: Record<string, string>) {
  dir = mkdtempSync(join(tmpdir(), "kaiju-guide-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, "guide", path)), { recursive: true });
    writeFileSync(join(dir, "guide", path), content);
  }
  mkdirSync(join(dir, "notes"));
  for (const [name, content] of Object.entries(notes ?? {})) {
    writeFileSync(join(dir, "notes", name), content);
  }
  const out = join(dir, "pages.ts");
  const args = [SCRIPT, join(dir, "guide"), out, ...(notes ? [join(dir, "notes")] : [])];
  const r = spawnSync(process.execPath, args, { encoding: "utf8" });
  return { ...r, out };
}

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

const PAGE = "---\ntitle: A\nsummary: S.\nsection: Memory\n---\nSee [b](sub/b.md).\n";
const B = "---\ntitle: B\nsummary: S.\nsection: Memory\n---\nB.\n";

describe("scripts/generate-guide.mjs", () => {
  it("writes the pages as a typed module", () => {
    const r = run({ "a.md": PAGE, "sub/b.md": B });
    expect(r.status, r.stderr).toBe(0);
    const source = readFileSync(r.out, "utf8");
    expect(source).toContain('import type { GuidePage } from "../loader.js";');
    expect(source).toContain("export const GUIDE_PAGES: readonly GuidePage[] = [");
    expect(source).toContain('"slug": "sub/b"');
    expect(source).toContain("(/docs/sub/b)");
  });

  it("exits 1 and lists every problem", () => {
    const r = run({
      "a.md": PAGE.replace("section: Memory", "section: Nope"),
      "c.md": "---\nsummary: S.\nsection: Memory\n---\n[x](gone.md)\n",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('docs/guide/a.md: unknown section "Nope"');
    expect(r.stderr).toContain("docs/guide/c.md: title is required");
  });

  it("writes the release notes beside the pages (KOBE-1000)", () => {
    const note = "title: T\nsummary: S.\nguide: sub/b.md#x-marks\naudience: admin\n";
    const r = run(
      { "a.md": PAGE, "sub/b.md": `${B}\n## X marks\n` },
      { "2026-12-11-t.yaml": note },
    );
    expect(r.status, r.stderr).toBe(0);
    const source = readFileSync(join(dir, "release-notes.ts"), "utf8");
    expect(source).toContain("export const RELEASE_NOTES: readonly ReleaseNote[] = [");
    expect(source).toContain('"href": "/docs/sub/b#x-marks"');
  });

  it("exits 1 on a malformed release note (KOBE-1000)", () => {
    const r = run({ "a.md": PAGE, "sub/b.md": B }, { "2026-12-11-t.yaml": "title: T\n" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("docs/release-notes/2026-12-11-t.yaml: summary is required");
  });

  it("exits 1 when the release notes folder is missing, never building without notes", () => {
    const r = run({ "a.md": PAGE, "sub/b.md": B }, {});
    rmSync(join(dir, "notes"), { recursive: true });
    const again = spawnSync(
      process.execPath,
      [SCRIPT, join(dir, "guide"), join(dir, "pages.ts"), join(dir, "notes")],
      { encoding: "utf8" },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(again.status).toBe(1);
    expect(again.stderr).toContain("cannot read the release notes");
  });
});
