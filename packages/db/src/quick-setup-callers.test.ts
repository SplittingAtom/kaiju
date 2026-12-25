import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./schema/index.js";
import { TEAM_TABLES, USER_TABLES } from "./tenancy.js";
import {
  QUICK_SETUP_COLUMN_GRANTS,
  QUICK_SETUP_SITE_WIDE_GRANTS,
  QUICK_SETUP_TEAM_TABLES,
} from "./tenancy/quick-setup-role.js";

/**
 * Skills QuickSetup (KOBE-993; CLAUDE.md non-negotiables, user-approved 2026-12-12): a Site admin
 * reaches a Workspace they are not a member of only through `withQuickSetupTeam()`, only from the
 * files listed here, and those files, and every helper they call (followed through imports, by
 * declaration), name only the Workspace tables of the exception (never conversations, files,
 * memory or other team data), in raw SQL or as Drizzle tables. Since KOBE-1092 Postgres enforces
 * the same list (the QuickSetup role); this is the second check. Test code is not scanned.
 */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** The only files that may call (or otherwise name) `withQuickSetupTeam`, with why. */
const ALLOWED_CALLERS: Readonly<Record<string, string>> = {
  "packages/db/src/quick-setup.ts": "the definition",
  "services/server/src/skills/quick-setup/columns.ts": "the grid's Workspace column (reads)",
  "services/server/src/skills/quick-setup/evaluate.ts": "a staged change's Workspace source",
  "services/server/src/skills/quick-setup/apply.ts": "Save: each change touching a Workspace",
};

/** The QuickSetup server module: every file in it, and every helper it calls, is held to the table rule below. */
const MODULE = "services/server/src/skills/quick-setup/";
/** Imported helpers are followed only inside the server's sources. */
const FOLLOW = "services/server/src/";
/** Code the module is handed rather than imports (`QuickSetupDeps.store`), walked whole. */
const INJECTED = ["services/server/src/skills/skill-store.ts"];

/**
 * Workspace tables QuickSetup may name (CLAUDE.md, KOBE-993 and its 2026-12-12 extension): skill
 * metadata and installs, their versions and approvals (reviews), skill install state, and
 * `team_members` read-only for user ids and roles. The QuickSetup role (KOBE-1092) is granted the
 * same; this guard is the second check, before any code runs.
 */
const ALLOWED_TEAM_TABLES = [
  "team_skills",
  "team_skill_versions",
  "team_skill_reviews",
  "team_skill_installs",
  "member_skill_enablements",
  "team_skill_requests",
  "team_skill_optouts",
  "team_skill_blocks",
] as const;
const READ_ONLY = "team_members";
const ALLOWED = new Set<string>([...ALLOWED_TEAM_TABLES, READ_ONLY]);

const SOURCE = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|sql|sh|bash|py)$/;
const TEST_CODE = /(?:\.test\.[a-z]+$|(?:^|\/)(?:testing|test-support|__tests__)\/)/;
const PLAIN_IMPORT = /\b(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s*from\s*["'][^"']+["'];?/g;
const CALLS = /\bwithQuickSetupTeam\b/;
/** Anything that changes the role a statement runs as (the QuickSetup role's escape hatches). */
const ROLE_CHANGE =
  /\b(?:SET|RESET)\s+(?:LOCAL\s+|SESSION\s+)?ROLE\b|\bSESSION\s+AUTHORIZATION\b|set_config\(\s*['"`]role['"`]/i;

/** Drizzle table objects by their export name (`teamMembers` → `team_members`). */
const DRIZZLE_TABLES = new Map(
  Object.entries(schema)
    .filter(([, v]) => is(v, PgTable))
    .map(([k, v]) => [k, getTableName(v as PgTable)] as const),
);

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

/** Whether `source` names withQuickSetupTeam beyond a plain (un-renamed) import or re-export. */
function callsQuickSetup(source: string): boolean {
  const rest = withoutComments(source).replace(PLAIN_IMPORT, (s) => (/\bas\b/.test(s) ? s : ""));
  return CALLS.test(rest);
}

/** A Drizzle table object used as one: queried, joined, written, or interpolated into `sql`. */
const drizzleUse = (ident: string) =>
  new RegExp(
    `\\.(?:from|insert|update|delete|\\w*[jJ]oin)\\(\\s*${ident}\\b|\\$\\{\\s*${ident}\\s*\\}|getTableColumns\\(\\s*${ident}\\b`,
  );

/**
 * The team and user tables `code` names: in SQL (after FROM, JOIN, INTO, UPDATE, TABLE) or as a
 * Drizzle table object (`.from(teamMembers)`).
 */
function tablesNamed(code: string): string[] {
  const tables: string[] = [...TEAM_TABLES, ...USER_TABLES];
  const inSql = tables.filter((t) =>
    new RegExp(`\\b(?:FROM|JOIN|INTO|UPDATE|TABLE)\\s+(?:"?public"?\\.)?"?${t}\\b`, "i").test(code),
  );
  const inDrizzle = [...DRIZZLE_TABLES]
    .filter(([ident, t]) => tables.includes(t) && drizzleUse(ident).test(code))
    .map(([, t]) => t);
  return [...new Set([...inSql, ...inDrizzle])];
}

/** A write to `team_members`, raw or Drizzle. */
const MEMBER_WRITE =
  /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"?public"?\.)?"?team_members\b|\.(?:insert|update|delete)\(\s*teamMembers\b/i;

interface Module {
  /** Top-level declarations by name, comments and imports removed. */
  readonly decls: ReadonlyMap<string, string>;
  /** Top-level code that is not a named declaration. */
  readonly rest: string;
  /** Local name → [resolved file, imported name] for relative value imports. */
  readonly imports: ReadonlyMap<string, readonly [string, string]>;
  /** Re-exports: exported name → [resolved file, its name there]. */
  readonly reexports: ReadonlyMap<string, readonly [string, string]>;
}

const DECL =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|const|let|var|class|enum)\s+([A-Za-z_$][\w$]*)/;
const TYPE_DECL = /^(?:export\s+)?(?:declare\s+)?(?:interface|type)\s/;
const IMPORT = /\b(import|export)\s+(type\s+)?\{([^}]*)\}\s*from\s*["'](\.[^"']+)["'];?/g;
/** Default and namespace imports: followed as the whole file. */
const WHOLE_IMPORT = /\bimport\s+(?:\*\s+as\s+)?([A-Za-z_$][\w$]*)\s+from\s*["'](\.[^"']+)["'];?/g;

function resolve(from: string, spec: string): string | null {
  const base = posix.join(posix.dirname(from), spec);
  for (const f of [base.replace(/\.js$/, ".ts"), base.replace(/\.js$/, ".tsx"), `${base}/index.ts`])
    if (f.startsWith(FOLLOW) && existsSync(`${ROOT}${f}`)) return f;
  return null;
}

const modules = new Map<string, Module>();
function moduleOf(file: string): Module {
  const cached = modules.get(file);
  if (cached) return cached;
  const source = withoutComments(readFileSync(`${ROOT}${file}`, "utf8"));
  const imports = new Map<string, readonly [string, string]>();
  const reexports = new Map<string, readonly [string, string]>();
  for (const m of source.matchAll(IMPORT)) {
    const target = m[2] ? null : resolve(file, m[4] ?? "");
    if (!target) continue;
    for (const part of (m[3] ?? "").split(",")) {
      const [name, local] = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);
      if (!name || /^type\s/.test(part.trim())) continue;
      (m[1] === "import" ? imports : reexports).set(local ?? name, [target, name]);
    }
  }
  for (const m of source.matchAll(WHOLE_IMPORT)) {
    const target = resolve(file, m[2] ?? "");
    if (target && m[1]) imports.set(m[1], [target, "*"]);
  }
  const decls = new Map<string, string>();
  let rest = "";
  let current: string | null = null;
  let skipping = false;
  for (const line of source.replace(IMPORT, "").replace(WHOLE_IMPORT, "").split("\n")) {
    if (/^\S/.test(line)) {
      const decl = DECL.exec(line);
      skipping = TYPE_DECL.test(line);
      current = decl?.[1] ?? null;
      if (current) decls.set(current, "");
    }
    if (skipping) continue;
    if (current) decls.set(current, `${decls.get(current)}${line}\n`);
    else rest += `${line}\n`;
  }
  const mod = { decls, rest, imports, reexports };
  modules.set(file, mod);
  return mod;
}

/**
 * Everything QuickSetup's code reaches: every file of the module whole, then each helper it calls
 * (its top-level declaration only), followed through relative imports and same-file helpers,
 * inside the server's sources. A helper that cannot be found by name is taken whole.
 */
function reached(files: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const queue: [string, string | null][] = files.map((f) => [f, null]);
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [file, asked] = next;
    const name = asked === "*" ? null : asked;
    const key = `${file}${name ? `#${name}` : ""}`;
    if (out.has(key)) continue;
    const mod = moduleOf(file);
    const via = name ? mod.reexports.get(name) : undefined;
    if (name && !mod.decls.has(name) && via) {
      out.set(key, "");
      queue.push([via[0], via[1]]);
      continue;
    }
    const text =
      name && mod.decls.has(name)
        ? (mod.decls.get(name) ?? "")
        : [mod.rest, ...mod.decls.values()].join("\n");
    out.set(key, text);
    const refers = (id: string) =>
      new RegExp(`(?<![\\w$.])${id.replace("$", "\\$")}\\b`).test(text);
    for (const local of mod.decls.keys())
      if (local !== name && refers(local)) queue.push([file, local]);
    for (const [local, target] of mod.imports)
      if (refers(local)) queue.push([target[0], target[1]]);
  }
  return out;
}

function trackedSources(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" });
  return out
    .split("\0")
    .filter((f) => SOURCE.test(f) && !TEST_CODE.test(f) && !f.includes("node_modules/"));
}

describe("QuickSetup's Workspace access (KOBE-993)", () => {
  it("recognises calls, and not plain imports or comments", () => {
    expect(callsQuickSetup("await withQuickSetupTeam(db, id, 'x', fn)")).toBe(true);
    expect(callsQuickSetup(`import { withQuickSetupTeam as w } from "@kaiju/db";`)).toBe(true);
    expect(callsQuickSetup(`import { withQuickSetupTeam } from "@kaiju/db";`)).toBe(false);
    expect(callsQuickSetup(`export { withQuickSetupTeam } from "./quick-setup.js";`)).toBe(false);
    expect(callsQuickSetup("// withQuickSetupTeam\n/* withQuickSetupTeam */")).toBe(false);
  });

  it("only the listed files call withQuickSetupTeam", () => {
    const files = trackedSources();
    expect(files.length).toBeGreaterThan(500);
    const callers = files.filter((f) => callsQuickSetup(readFileSync(`${ROOT}${f}`, "utf8")));
    expect(
      callers.filter((f) => !Object.hasOwn(ALLOWED_CALLERS, f)),
      "a new QuickSetup caller: get it reviewed and listed here (CLAUDE.md, KOBE-993)",
    ).toEqual([]);
    expect(Object.keys(ALLOWED_CALLERS).filter((f) => !callers.includes(f))).toEqual([]);
  });

  it("recognises raw SQL and Drizzle tables, and follows imported helpers", () => {
    expect(tablesNamed("SELECT * FROM threads JOIN team_skills")).toContain("threads");
    expect(tablesNamed("SELECT * FROM team_skill_installs")).toEqual(["team_skill_installs"]);
    expect(tablesNamed("UPDATE public.semantic_memory_items SET x = 1")).toContain(
      "semantic_memory_items",
    );
    expect(tablesNamed("await tx.select().from(teamMembers).where(x)")).toEqual(["team_members"]);
    expect(tablesNamed("q.innerJoin(threads, on)")).toEqual(["threads"]);
    expect(tablesNamed("sql`SELECT 1 FROM ${files}`")).toEqual(["files"]);
    expect(tablesNamed("const files = new Map(); for (const threads of x) {}")).toEqual([]);
    expect(MEMBER_WRITE.test("await tx.insert(teamMembers).values(v)")).toBe(true);
    expect(MEMBER_WRITE.test("SELECT role FROM team_members")).toBe(false);
    expect(ROLE_CHANGE.test("await tx.execute(sql`RESET ROLE`)")).toBe(true);
    expect(ROLE_CHANGE.test("SELECT set_config('role', 'x', true)")).toBe(true);
    expect(ROLE_CHANGE.test("const role = 'member'")).toBe(false);
    // CR-2's blind spot: helpers imported from outside the module are walked, by declaration.
    const keys = [...reached([`${MODULE}apply.ts`]).keys()];
    for (const helper of [
      "services/server/src/skills/access.ts#setTeamSkillAccessIn",
      "services/server/src/skills/team-installs.ts#catalogSkillInstallIn",
      "services/server/src/skills/team-installs.ts#uninstallCatalogSkillIn",
      "services/server/src/skills/review.ts#decideReviewIn",
      "services/server/src/skills/registry/retire.ts#deprecateSkillIn",
    ])
      expect(keys).toContain(helper);
    // ...and only what is called: team-installs.ts' audit reads for the install list are not.
    expect(keys).not.toContain("services/server/src/skills/team-installs.ts#listTeamSkillInstalls");
  });

  it("the QuickSetup role is granted exactly the allowed Workspace tables (KOBE-1092)", () => {
    expect([...QUICK_SETUP_TEAM_TABLES].sort()).toEqual([...ALLOWED_TEAM_TABLES].sort());
    expect(QUICK_SETUP_COLUMN_GRANTS.team_members).toEqual({
      SELECT: ["team_id", "user_id", "role"],
    });
    const teamOrUser = new Set<string>([...TEAM_TABLES, ...USER_TABLES]);
    const siteWide = [
      ...Object.keys(QUICK_SETUP_SITE_WIDE_GRANTS),
      ...Object.keys(QUICK_SETUP_COLUMN_GRANTS),
    ].filter((t) => t !== READ_ONLY);
    expect(siteWide.filter((t) => teamOrUser.has(t))).toEqual([]);
  });

  it("QuickSetup and every helper it calls name no Workspace table beyond the allowed ones", () => {
    const files = trackedSources().filter(
      (f) => (f.startsWith(MODULE) || Object.hasOwn(ALLOWED_CALLERS, f)) && f.startsWith(FOLLOW),
    );
    expect(files.length).toBeGreaterThanOrEqual(Object.keys(ALLOWED_CALLERS).length - 1);
    const code = reached([...files, ...INJECTED]);
    expect(code.size).toBeGreaterThan(files.length);
    const outside = [...code].flatMap(([at, text]) =>
      tablesNamed(text)
        .filter((t) => !ALLOWED.has(t))
        .map((t) => `${at}: ${t}`),
    );
    expect(outside, "QuickSetup reads only skill metadata and installs").toEqual([]);
    const writes = [...code].filter(([, text]) => MEMBER_WRITE.test(text)).map(([at]) => at);
    expect(writes, "team_members is read-only for QuickSetup").toEqual([]);
    const roles = [...code].filter(([, text]) => ROLE_CHANGE.test(text)).map(([at]) => at);
    expect(roles, "only withQuickSetupTeam() switches to and from the QuickSetup role").toEqual([]);
  });

  it("CLAUDE.md lists the exception and this guard", () => {
    const claude = readFileSync(`${ROOT}CLAUDE.md`, "utf8");
    expect(claude).toContain("(KOBE-993, user-approved 2026-12-12)");
    expect(claude).toContain("`packages/db/src/quick-setup.ts`");
    expect(claude).toContain("`packages/db/src/quick-setup-callers.test.ts`");
  });
});
