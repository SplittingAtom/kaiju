import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guard for KOBE-789 (spec delete-workspace §5.14, §12 "a walker missed by DW-2"): every query on
 * `teams` either names one Workspace (by id) or filters on its state, so a new walker of all teams
 * cannot act on a Workspace pending deletion, being deleted or deleted by accident. `scanTeams()`
 * takes the states as a required argument, so its callers are covered by the compiler; this scans
 * packages/db and services/server for drizzle (`.from(teams)`, `.innerJoin(teams, …)`) and raw SQL
 * (`FROM teams`, `JOIN teams`). A statement that really must see every state carries
 * `team-walker-ok: <reason>`. Each walker and its choice of states is listed in
 * docs/ledger/KOBE-789.md.
 */
const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const ROOTS = ["packages/db/src", "services/server/src"];

/** Any of these in the statement: it names one Workspace, filters on state, or says why not. */
const MARKERS = [
  /teamStateIn\(/,
  /\bstate\s*(=|IN\b)/i,
  /\b(eq|inArray)\(\s*teams\.id\s*,/,
  /\b(t\.)?id\s*=\s*(\$\{|\$\d|[a-z_]+\.)/i,
  /team-walker-ok:/,
];

const DRIZZLE = /\.(from|innerJoin|leftJoin|update)\(\s*teams\b/g;
const RAW = /\b(FROM|JOIN|UPDATE)\s+"?teams"?\b(?!_)/g;

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!["testing", "test-support", "node_modules"].includes(name)) sources(path, out);
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** The TS statement around the match (raw SQL too: nested template literals end no statement). */
function statement(text: string, at: number): string {
  const end = text.indexOf(";", at);
  const start = text.lastIndexOf(";", at);
  return text.slice(start + 1, end === -1 ? undefined : end);
}

function isComment(text: string, at: number): boolean {
  const lineStart = text.lastIndexOf("\n", at) + 1;
  return /^\s*(\*|\/\/|\/\*)/.test(text.slice(lineStart, at));
}

export function findUnfilteredWalkers(text: string): string[] {
  const problems: string[] = [];
  for (const pattern of [DRIZZLE, RAW]) {
    for (const match of text.matchAll(pattern)) {
      const at = match.index ?? 0;
      if (isComment(text, at)) continue;
      if (!MARKERS.some((m) => m.test(statement(text, at)))) {
        problems.push(`line ${text.slice(0, at).split("\n").length}: ${match[0]}`);
      }
    }
  }
  return problems;
}

describe("team walkers filter on the Workspace state (KOBE-789)", () => {
  it("finds every query on teams naming one Workspace, a state, or a reason", () => {
    const problems = ROOTS.flatMap((root) =>
      sources(join(REPO, root)).flatMap((file) =>
        findUnfilteredWalkers(readFileSync(file, "utf8")).map(
          (p) => `${relative(REPO, file)} ${p}`,
        ),
      ),
    );
    expect(problems).toEqual([]);
  });

  it("flags a walker without one (self-test)", () => {
    expect(
      findUnfilteredWalkers("const all = await db.select({ id: teams.id }).from(teams);"),
    ).toHaveLength(1);
    expect(findUnfilteredWalkers("sql`SELECT id FROM teams ORDER BY id`;")).toHaveLength(1);
    expect(
      findUnfilteredWalkers(
        "await db.select().from(teams).where(teamStateIn(WORKING_TEAM_STATES));",
      ),
    ).toEqual([]);
    expect(
      findUnfilteredWalkers("await db.select().from(teams).where(eq(teams.id, teamId));"),
    ).toEqual([]);
    expect(findUnfilteredWalkers("sql`SELECT settings FROM teams WHERE id = ${teamId}`;")).toEqual(
      [],
    );
    expect(findUnfilteredWalkers("sql`SELECT id FROM teams WHERE state = 'active'`;")).toEqual([]);
    expect(findUnfilteredWalkers("sql`SELECT 1 FROM team_members`;")).toEqual([]);
    expect(findUnfilteredWalkers("// SELECT * FROM teams\n")).toEqual([]);
  });
});
