import path from "node:path";
import { parseArgs } from "node:util";
import { checkSkillsRepo } from "../skills/repo-rules.js";

// `pnpm --filter @kaiju/server skills:check <repo> [--base <repo>]` (KOBE-1187): checks a Skills
// Repo's skills/ with Kaiju's own rules; `--base` is a checkout of the version it would replace.
// Exits 1 with one line per problem.
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { base: { type: "string" } },
});
const [repo] = positionals;
if (repo === undefined) {
  process.stderr.write("usage: check-skills-repo <repo> [--base <repo>]\n");
  process.exit(2);
}
const result = await checkSkillsRepo(
  path.resolve(repo, "skills"),
  values.base === undefined ? undefined : path.resolve(values.base, "skills"),
);
const print = (title: string, lines: readonly string[]) => {
  if (lines.length > 0) process.stdout.write(`${title}\n${lines.map((l) => `  ${l}\n`).join("")}`);
};
print("Skills", result.skills);
print("Scanner notes, for the reviewer", result.notes);
print("Problems", result.problems);
process.exitCode = result.problems.length > 0 ? 1 : 0;
