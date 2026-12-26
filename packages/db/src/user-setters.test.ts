import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Who may set `kaiju.user_id`, and who may call `withUser()` (KOBE-934; CLAUDE.md non-negotiables,
 * user-approved 2026-12-09). The setting opens one member's own user-table rows (their Site
 * connector credentials), so `withUser()` is its only setter, and every caller is listed here with
 * why the user id it passes is the acting member's own (or a lifecycle job's target). Scans every
 * tracked source, script and migration; test code (`*.test.*`, `testing/`, `test-support/`) is not
 * scanned: the probes set the user on purpose.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The only code allowed to set or name the user setting beyond a read. */
const ALLOWED_SETTERS: Readonly<Record<string, string>> = {
  "packages/db/src/with-user.ts": "the rule itself",
};
const ALLOWED_MENTIONS: Readonly<Record<string, string>> = {
  "packages/db/src/settings.ts": "defines USER_ID_SETTING",
  "packages/telemetry/src/spans.ts":
    "an OpenTelemetry span attribute name, not the Postgres setting",
};

/**
 * Files allowed to call (or otherwise name) `withUser`, each with the reason. Plain imports and
 * re-exports do not count. Add a file only after review: it must pass the signed-in member's own
 * id, the verified sandbox principal's, or a lifecycle job's target (deactivation, sweeps).
 */
const ALLOWED_CALLERS: Readonly<Record<string, string>> = {
  "packages/db/src/with-user.ts": "the definition",
  "services/server/src/connectors/site-credentials.ts":
    "the member's own store: set, replace, remove, list, promote; userId from the session",
  "services/server/src/connectors/site-credential-store.ts":
    "reveal, facts and the KOBE-778 lease for the verified sandbox principal's or session's user",
  "services/server/src/connectors/site-credential-lifecycle.ts":
    "lifecycle jobs: deactivation and reactivation hooks, connector-change sweep, offboarding backstop",
  "services/server/src/agents/suggestions/state.ts":
    "KOBE-1097: the member's own agent-suggestion state; userId from the session (/v1/me routes)",
};

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|sql|sh|bash|py)$/;
const TEST_CODE = /(?:\.test\.[a-z]+$|(?:^|\/)(?:testing|test-support|__tests__)\/)/;

const SETS_USER = [
  /set_config\s*\(\s*(?:'kaiju\.user_id'|"kaiju\.user_id"|\$\{\s*USER_ID_SETTING\s*\}|USER_ID_SETTING\b)/i,
  /\bSET\s+(?:LOCAL\s+|SESSION\s+)?["']?kaiju\.user_id\b/i,
];
const READ =
  /current_setting\(\s*(?:\$\{\s*USER_ID_SETTING\s*\}|'kaiju\.user_id'|"kaiju\.user_id")/gi;
const PLAIN_IMPORT = /\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s*from\s*["'][^"']+["'];?/g;
const MENTION = [
  /USER_ID_SETTING/,
  /kaiju\.user_id/i,
  // Built from parts: "kaiju" or "kaiju." joined to the rest, or interpolated into a template.
  /["'`]kaiju\.?["'`]\s*(?:\+|\|\|)\s*["'`]/i,
  /(?:\+|\|\|)\s*["'`]\.?user_id["'`]/i,
  /kaiju\.\$\{/i,
  /\$\{\s*["']kaiju["']\s*\}\.?user_id/i,
];

/**
 * `set_config(` whose first argument is not a string literal: a constant, an interpolation, a
 * positional parameter or a column could carry the user setting past the name checks above (the
 * telemetry attribute in spans.ts has the same text). Only the reviewed files below may do it.
 */
const COMPUTED_SET_CONFIG = /set_config\s*\(\s*(?![\s'"])/i;

/** Files allowed a computed set_config name, each with the setting it sets. */
const ALLOWED_COMPUTED_SETTERS: Readonly<Record<string, string>> = {
  "packages/db/src/with-user.ts": "USER_ID_SETTING: the rule itself",
  "packages/db/src/with-team.ts": "TEAM_ID_SETTING: withTeam()",
  "packages/db/src/team-scan.ts": "TEAM_ID_SETTING: scanTeams (KOBE-697)",
  "packages/db/src/quick-setup.ts": "TEAM_ID_SETTING: withQuickSetupTeam (KOBE-993)",
  "packages/db/src/break-glass/portable-read.ts":
    "TEAM_ID_SETTING: Site break-glass Workspace lookup (KOBE-697)",
  "packages/db/src/break-glass/read.ts":
    "BREAK_GLASS_GRANT_SETTING and BREAK_GLASS_ACTOR_SETTING (KOBE-16)",
};
const CALLS = /\bwithUser\b/;

function withoutComments(file: string, source: string): string {
  if (file.endsWith(".sql")) return source.replace(/--[^\n]*/g, "");
  if (/\.(?:sh|bash|py)$/.test(file)) return source.replace(/^\s*#[^\n]*/gm, "");
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

const stripPlainImports = (source: string): string =>
  source.replace(PLAIN_IMPORT, (statement) => (/\bas\b/.test(statement) ? statement : ""));

const setsUser = (source: string): boolean => SETS_USER.some((p) => p.test(source));

function mentionsUser(file: string, source: string): boolean {
  const rest = stripPlainImports(withoutComments(file, source).replace(READ, ""));
  return MENTION.some((pattern) => pattern.test(rest));
}

function computedSetter(file: string, source: string): boolean {
  return COMPUTED_SET_CONFIG.test(withoutComments(file, source));
}

const callsWithUser = (file: string, source: string): boolean =>
  CALLS.test(stripPlainImports(withoutComments(file, source)));

function trackedSources(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return out
    .split("\0")
    .filter((f) => SOURCE.test(f) && !TEST_CODE.test(f) && !f.includes("node_modules/"));
}

const read = (f: string): string => readFileSync(`${ROOT}${f}`, "utf8");

describe("user setters (KOBE-934)", () => {
  it("recognises the forms of setting or naming the user, and not other settings", () => {
    expect(setsUser("sql`SELECT set_config(${USER_ID_SETTING}, ${id}, true)`")).toBe(true);
    expect(setsUser("SELECT set_config('kaiju.user_id', '1', true)")).toBe(true);
    expect(setsUser("SET LOCAL kaiju.user_id = '1'")).toBe(true);
    expect(setsUser(`SET "kaiju.user_id" TO '1'`)).toBe(true);
    expect(setsUser("SELECT set_config('kobe.team_id', '1', true)")).toBe(false);
    expect(setsUser("NULLIF(current_setting('kaiju.user_id', true), '')::uuid")).toBe(false);
    const ts = (src: string) => mentionsUser("x.ts", src);
    expect(ts(`import { USER_ID_SETTING as U } from "./settings.js";`)).toBe(true);
    expect(ts("const s = USER_ID_SETTING;")).toBe(true);
    expect(ts(`const s = "kaiju." + "user_id";`)).toBe(true);
    expect(ts("const s = `kaiju.${'user_id'}`;")).toBe(true);
    expect(mentionsUser("x.sql", "SELECT set_config('kaiju.' || 'user_id', u, true);")).toBe(true);
    expect(ts("sql`SELECT current_setting(${USER_ID_SETTING}, true)`")).toBe(false);
    expect(ts(`import { USER_ID_SETTING } from "./settings.js";`)).toBe(false);
    expect(ts("// kaiju.user_id in prose")).toBe(false);
    expect(ts(`if (source !== "kaiju" || other) return;`)).toBe(false);
  });

  it("catches names built from parts and set_config with a computed name (review of #889)", () => {
    const ts = (src: string) => mentionsUser("x.ts", src);
    expect(ts(`const s = "kaiju" + ".user_id";`)).toBe(true);
    expect(ts(`const s = 'kaiju' + '.' + 'user_id';`)).toBe(true);
    expect(ts("const s = `${'kaiju'}.user_id`;")).toBe(true);
    expect(ts("const s = `${PREFIX}.user_id`;")).toBe(false); // caught at the set_config below
    expect(mentionsUser("x.sql", "SELECT set_config('kaiju' || '.user_id', u, true);")).toBe(true);
    const computed = (src: string) => computedSetter("x.ts", src);
    // The telemetry attribute (same text as the setting) or any variable as the name.
    expect(computed("sql`SELECT set_config(${SPAN_ATTRIBUTES.userId}, ${id}, true)`")).toBe(true);
    expect(computed("client.query('SELECT set_config($1, $2, true)', [name, id])")).toBe(true);
    expect(computed("SELECT set_config(name, id, true)")).toBe(true);
    expect(computed("SELECT set_config(  'lock_timeout', '5s', true)")).toBe(false);
    expect(computed(`SELECT set_config("kaiju.user_id", '1', true)`)).toBe(false);
    expect(computed("// set_config(..., true) in a comment")).toBe(false);
    expect(computedSetter("x.sql", "-- uses set_config(..., true)")).toBe(false);
  });

  it("only reviewed files call set_config with a name that is not a string literal", () => {
    const files = trackedSources().filter((f) => computedSetter(f, read(f)));
    expect(
      files.filter((f) => !Object.hasOwn(ALLOWED_COMPUTED_SETTERS, f)),
      "set_config with a computed setting name: use a literal, or review and list it",
    ).toEqual([]);
    expect(Object.keys(ALLOWED_COMPUTED_SETTERS).filter((f) => !files.includes(f))).toEqual([]);
  });

  it("recognises calls and aliases of withUser, not imports or prose", () => {
    expect(callsWithUser("x.ts", "await withUser(db, id, fn)")).toBe(true);
    expect(callsWithUser("x.ts", "const w = withUser;")).toBe(true);
    expect(callsWithUser("x.ts", `import { withUser as w } from "@kaiju/db";`)).toBe(true);
    expect(callsWithUser("x.ts", `import { withUser, withTeam } from "@kaiju/db";`)).toBe(false);
    expect(callsWithUser("x.ts", "/** opened by withUser() */")).toBe(false);
  });

  it("only with-user.ts sets kaiju.user_id, and nothing else names it beyond a read", () => {
    const files = trackedSources();
    expect(files.length).toBeGreaterThan(500);
    const setters = files.filter((f) => setsUser(read(f)));
    expect(setters, "a new user setter: use withUser()").toEqual(Object.keys(ALLOWED_SETTERS));
    const allowed = { ...ALLOWED_SETTERS, ...ALLOWED_MENTIONS };
    const mentioning = files.filter((f) => mentionsUser(f, read(f)));
    expect(
      mentioning.filter((f) => !Object.hasOwn(allowed, f)),
      "names kaiju.user_id / USER_ID_SETTING beyond a read: use withUser()",
    ).toEqual([]);
    expect(Object.keys(ALLOWED_MENTIONS).filter((f) => !mentioning.includes(f))).toEqual([]);
  });

  it("only allowlisted files call withUser()", () => {
    const callers = trackedSources().filter((f) => callsWithUser(f, read(f)));
    expect(
      callers.filter((f) => !Object.hasOwn(ALLOWED_CALLERS, f)),
      "a new withUser() caller: review that it passes the member's own id, then list it here",
    ).toEqual([]);
    expect(Object.keys(ALLOWED_CALLERS).filter((f) => !callers.includes(f))).toEqual([]);
  });

  it("CLAUDE.md documents the exception and its guard", () => {
    const claude = read("CLAUDE.md");
    expect(claude).toContain("KOBE-934, user-approved 2026-12-09");
    expect(claude).toContain("`packages/db/src/with-user.ts`");
    expect(claude).toContain("`packages/db/src/user-setters.test.ts`");
  });
});
