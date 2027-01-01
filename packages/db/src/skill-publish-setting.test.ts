import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Who may name `kaiju.skill_publish` (KOBE-1186). A Catalog skill whose publisher is `kaiju` is
 * approved without a reviewer, and the trigger of migration 0342 lets one be made only while this
 * setting is `on`. Only the code that publishes Kaiju's own packages may set it, for the one insert
 * and only transaction-locally. This scans every tracked source, script and migration (tests
 * excluded, like `run-usage-retention-setting.test.ts`).
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SETTER = "services/server/src/skills/kaiju-seed.ts";
const MIGRATION = "packages/db/drizzle/0342_kaiju_skill_publish_guard.sql";

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|sql|sh|bash|py)$/;
const TEST_CODE = /(?:\.test\.[a-z]+$|(?:^|\/)(?:testing|test-support|__tests__)\/)/;
/** The name; `user-setters.test.ts` refuses any setting name built up from `kaiju.`. */
const MENTION = /skill_publish\b(?!_)/i;
const SETS = /set_config\('kaiju\.skill_publish', '(on|)', true\)/g;

function withoutComments(file: string, source: string): string {
  if (file.endsWith(".sql")) return source.replace(/--[^\n]*/g, "");
  if (/\.(?:sh|bash|py)$/.test(file)) return source.replace(/^\s*#[^\n]*/gm, "");
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}
const read = (file: string) => withoutComments(file, readFileSync(`${ROOT}${file}`, "utf8"));

describe("kaiju.skill_publish setters (KOBE-1186)", () => {
  it("only the Kaiju skill publisher and its migration name it", () => {
    const files = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
      .split("\0")
      .filter((f) => SOURCE.test(f) && !TEST_CODE.test(f) && !f.includes("node_modules/"));
    expect(files.length).toBeGreaterThan(500);
    expect(files).toContain(SETTER);
    const named = files.filter((f) => MENTION.test(read(f)));
    expect(named.filter((f) => f !== SETTER && f !== MIGRATION)).toEqual([]);
  });

  it("is set transaction-locally for the insert, then cleared", () => {
    const code = read(SETTER);
    expect([...code.matchAll(SETS)].map((m) => m[1])).toEqual(["on", ""]);
    expect(MENTION.test(code.replace(SETS, ""))).toBe(false);
  });
});
