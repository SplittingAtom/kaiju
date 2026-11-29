import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guard for KOBE-789 (spec delete-workspace §5.14, §12 "a walker missed by DW-2"): every query on
 * `teams` either names one Workspace or filters on its state, so a new walker of all teams cannot
 * act on a Workspace pending deletion, being deleted or deleted by accident. `scanTeams()` takes
 * the states as a required argument, so its callers are covered by the compiler; this scans
 * packages/db, services/server and the CLI for drizzle (`.from(teams)`, `.innerJoin(teams, …)`)
 * and raw SQL (`FROM teams`, `JOIN public.teams`, …). A query that really must see every state, or
 * joins teams only for display, carries `team-walker-ok: <reason>` (in the query, or earlier in the
 * same statement). Each walker and its states is listed in docs/ledger/KOBE-789.md.
 *
 * What counts, per query (only the query itself is read, never the code around it):
 * - drizzle: the call chain that starts at the match (`.from(teams).where(…).orderBy(…)`):
 *   `teamStateIn(` or `teams.state`; on `.from(teams)` also `eq(teams.id, …)`/`inArray(teams.id, …)`;
 *   on a join, a team bound to a plain variable (`eq(x.teamId, teamId)`), since the join condition
 *   itself (`eq(teams.id, x.teamId)`) names no Workspace.
 * - raw SQL: the template literal around the match: `teams.state`/`<alias>.state`, or bare
 *   `state` when `teams` is the only table; `id`/`<alias>.id`/any `team_id` equal to a bound
 *   parameter (`${…}`, `$1`).
 */
const REPO = fileURLToPath(new URL("../../../../", import.meta.url));
const ROOTS = ["packages/db/src", "services/server/src", "packages/cli/src"];

const OK = /team-walker-ok:/;
const DRIZZLE = /\.(from|innerJoin|leftJoin|rightJoin|fullJoin|update)\(\s*teams\b(?!\w)/g;
const RAW = /\b(FROM|JOIN|UPDATE)\s+(public\.)?"?teams"?(?![\w"])/g;

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!["testing", "test-support", "node_modules", "dist"].includes(name)) sources(path, out);
    } else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".d.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** Index after the bracket that closes the one at `open` (string and template aware enough). */
function closing(text: string, open: number): number {
  const pairs: Record<string, string> = { "(": ")", "{": "}", "[": "]" };
  const stack: string[] = [];
  for (let i = open; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipString(text, i);
      continue;
    }
    if (pairs[ch]) stack.push(pairs[ch]);
    else if (ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  return text.length;
}

/** Index of the quote that ends the string starting at `at` (`${…}` in templates skipped). */
function skipString(text: string, at: number): number {
  const quote = text[at];
  for (let i = at + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\") i++;
    else if (quote === "`" && ch === "$" && text[i + 1] === "{") i = closing(text, i + 1) - 1;
    else if (ch === quote) return i;
  }
  return text.length;
}

/** The drizzle chain from the match: the call itself and every `.method(…)` chained after it. */
function chainFrom(text: string, at: number): string {
  let end = closing(text, text.indexOf("(", at));
  for (;;) {
    const rest = /^\s*\.\s*(\w+)\s*(\()?/.exec(text.slice(end));
    if (!rest) break;
    end += rest[0].length;
    if (rest[2]) end = closing(text, end - 1);
  }
  return text.slice(at, end);
}

/** The template literal holding `at` (nested `${…}` templates do not end it). */
function literalAround(text: string, at: number): string {
  let start = at;
  for (let depth = 0; start > 0; start--) {
    const ch = text[start];
    if (ch === "}") depth++;
    else if (ch === "{" && text[start - 1] === "$") depth = Math.max(0, depth - 1);
    else if (ch === "`" && depth === 0) break;
  }
  const end = skipString(text, start);
  return text.slice(start, end + 1);
}

/** The statement's text before the match (back to a line whose code ends one), for a reason. */
function precedingLines(text: string, at: number): string {
  const lines = text.slice(0, at).split("\n");
  const out: string[] = [lines.pop() ?? ""];
  for (let line = lines.pop(); line !== undefined; line = lines.pop()) {
    const code = /^\s*(\*|\/\*|\/\/|--)/.test(line) ? "" : line.replace(/\/\/.*$/, "");
    if (code.includes(";")) break;
    out.unshift(line);
  }
  return out.join("\n");
}

function drizzleOk(kind: string, chain: string): boolean {
  if (/teamStateIn\(|\bteams\.state\b/.test(chain)) return true;
  if (kind === "from" || kind === "update") return /\b(eq|inArray)\(\s*teams\.id\s*,/.test(chain);
  // A join: one Workspace bound to a plain variable somewhere in the chain.
  return /\beq\(\s*\w+\.(teamId|id)\s*,\s*[a-z_]\w*\s*\)/.test(
    chain.replace(/eq\(\s*teams\.id\s*,\s*\w+\.\w+\s*\)/g, ""),
  );
}

function rawOk(sql: string): boolean {
  const from =
    /\b(?:FROM|JOIN|UPDATE)\s+(?:public\.)?"?teams"?(?:\s+(?:AS\s+)?(?!(?:WHERE|ON|SET|JOIN|LEFT|INNER|ORDER|GROUP|LIMIT|FOR)\b)(\w+))?/i.exec(
      sql,
    );
  const alias = from?.[1];
  const names = ["teams", ...(alias ? [alias] : [])].join("|");
  const param = String.raw`\s*=\s*(\$\{|\$\d)`;
  if (new RegExp(String.raw`\b(${names})\.state\b`).test(sql)) return true;
  if (new RegExp(String.raw`\b(${names})\.id${param}`).test(sql)) return true;
  if (new RegExp(String.raw`\bteam_id${param}`).test(sql)) return true;
  // `FROM teams [t] WHERE [t.]id = $x` / `... WHERE [t.]state ...`, also as a subquery.
  const head = String.raw`\b(FROM|UPDATE)\s+(public\.)?"?teams"?(\s+\w+)?(\s+SET\s+[\s\S]*?)?\s+WHERE\s+(\w+\.)?`;
  if (new RegExp(`${head}id${param}`, "i").test(sql)) return true;
  return new RegExp(`${head}state\\b`, "i").test(sql) && !/\bJOIN\b/i.test(sql);
}

function isComment(text: string, at: number): boolean {
  const lineStart = text.lastIndexOf("\n", at) + 1;
  return /^\s*(\*|\/\/|\/\*)/.test(text.slice(lineStart, at));
}

export function findUnfilteredWalkers(text: string): string[] {
  const problems: string[] = [];
  const report = (at: number, what: string) =>
    problems.push(`line ${text.slice(0, at).split("\n").length}: ${what}`);
  for (const match of text.matchAll(DRIZZLE)) {
    const at = match.index;
    if (isComment(text, at)) continue;
    const chain = chainFrom(text, at);
    if (!OK.test(chain) && !OK.test(precedingLines(text, at)) && !drizzleOk(match[1] ?? "", chain))
      report(at, match[0]);
  }
  for (const match of text.matchAll(RAW)) {
    const at = match.index;
    if (isComment(text, at)) continue;
    const sql = literalAround(text, at);
    if (!OK.test(sql) && !OK.test(precedingLines(text, at)) && !rawOk(sql)) report(at, match[0]);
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

  it.each([
    ["drizzle walker", "const all = await db.select({ id: teams.id }).from(teams);"],
    ["raw walker", "sql`SELECT id FROM teams ORDER BY id`;"],
    ["schema-qualified", "sql`SELECT id FROM public.teams ORDER BY id`;"],
    [
      "another table's state",
      "sql`SELECT t.id FROM teams t JOIN sandboxes s ON s.team_id = t.id WHERE s.state = 'awake'`;",
    ],
    [
      "a variable named state",
      "const state = 'x', all = await db.select({ id: teams.id }).from(teams);",
    ],
    [
      "a filter in the loop body",
      "for (const t of await db.select({ id: teams.id }).from(teams)) { const id = t.id; }",
    ],
    ["a bare join", "await db.select().from(x).innerJoin(teams, eq(teams.id, x.teamId));"],
    [
      "a raw join",
      "sql`SELECT p.id, t.name FROM proposals p JOIN teams t ON t.id = p.from_team_id`;",
    ],
  ])("flags %s (self-test)", (_name, code) => {
    expect(findUnfilteredWalkers(code)).toHaveLength(1);
  });

  it.each([
    ["state filter", "await db.select().from(teams).where(teamStateIn(WORKING_TEAM_STATES));"],
    ["by id", "await db.select().from(teams).where(eq(teams.id, teamId));"],
    ["raw by id", "sql`SELECT settings FROM teams WHERE id = ${teamId}`;"],
    ["raw state", "sql`SELECT id FROM teams WHERE state = 'active'`;"],
    [
      "raw alias state",
      "sql`SELECT t.id FROM teams t JOIN x ON x.team_id = t.id WHERE t.state = 'active'`;",
    ],
    [
      "join bound to one team",
      "await tx.select().from(x).innerJoin(teams, eq(teams.id, x.teamId)).where(and(eq(x.teamId, teamId), eq(x.id, id)));",
    ],
    [
      "raw join bound to one team",
      "sql`SELECT t.settings FROM projects p JOIN teams t ON t.id = p.team_id WHERE p.team_id = ${teamId}`;",
    ],
    [
      "nested template",
      "sql`UPDATE teams SET settings = jsonb_set(settings, ${`{${KEY}}`}::text[], ${v}) WHERE id = ${teamId}`;",
    ],
    ["a reason", "// team-walker-ok: display only\nawait db.select().from(teams);"],
    ["not teams", "sql`SELECT 1 FROM team_members`;"],
    ["a comment", "// SELECT * FROM teams\n"],
  ])("accepts %s (self-test)", (_name, code) => {
    expect(findUnfilteredWalkers(code)).toEqual([]);
  });
});
