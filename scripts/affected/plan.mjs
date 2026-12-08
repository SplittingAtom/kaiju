#!/usr/bin/env node
// What `pnpm verify` and CI run for this checkout (KOBE-927): the workspace packages affected by
// the change against origin/main (merge base), with their dependants (Turbo), plus the packages
// that read a changed file across folders. Rules in lib.mjs.
//
//   node scripts/affected/plan.mjs                  JSON plan on stdout, summary on stderr
//   node scripts/affected/plan.mjs --shell          KAIJU_PLAN_* assignments for `eval`
//   node scripts/affected/plan.mjs --github-output  key=value lines appended to $GITHUB_OUTPUT
//   --full <reason>        force the full suite (CI: merge_group, main)
//   --files-out <path>     write the changed files that still exist, NUL-separated (for prettier)
//
// Base: $KAIJU_AFFECTED_BASE, else `git merge-base origin/main HEAD`; without one, the full suite.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DB_GUARD_FILES, plan, stripComments } from "./lib.mjs";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const MAX_SOURCE_BYTES = 2_000_000;

const git = (...args) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const lines = (out) => out.split("\n").filter(Boolean);

function turboJson(args) {
  const out = execFileSync("pnpm", ["exec", "turbo", "ls", "--output=json", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
  return JSON.parse(out.slice(out.indexOf("{")));
}

/** Every workspace package, as Turbo sees it, with its scripts. */
export function workspacePackages() {
  return turboJson([]).packages.items.map(({ name, path }) => ({
    name,
    dir: path,
    scripts: Object.keys(
      JSON.parse(readFileSync(join(ROOT, path, "package.json"), "utf8")).scripts ?? {},
    ),
  }));
}

/** Seeds plus everything that depends on them (Turbo's `...pkg`), and Turbo's own `...[base]`. */
export function withDependants(seeds, base) {
  const filters = seeds.map((s) => `--filter=...${s}`);
  if (base) filters.push(`--filter=...[${base}]`);
  return turboJson(filters).packages.items.map((p) => p.name);
}

/** Tracked text files of every package (Markdown aside), comment-stripped. */
export function packageSources(packages) {
  const out = [];
  for (const pkg of packages) {
    for (const file of lines(git("ls-files", "--", pkg.dir))) {
      if (file.endsWith(".md")) continue; // prose reads nothing
      const abs = join(ROOT, file);
      if (!existsSync(abs) || statSync(abs).size > MAX_SOURCE_BYTES) continue;
      const text = readFileSync(abs, "utf8");
      if (text.includes("\0")) continue;
      out.push({ pkg: pkg.name, text: stripComments(text) });
    }
  }
  return out;
}

function resolveBase() {
  if (process.env.KAIJU_AFFECTED_BASE) return process.env.KAIJU_AFFECTED_BASE;
  try {
    return git("merge-base", "origin/main", "HEAD").trim();
  } catch {
    return undefined;
  }
}

/** Committed, staged, unstaged and untracked changes against the base, renames as both paths. */
export function changedFiles(base) {
  const files = new Set([
    ...lines(git("diff", "--name-only", "--no-renames", base)),
    ...lines(git("ls-files", "--others", "--exclude-standard")),
  ]);
  return [...files].sort();
}

function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i === -1 ? undefined : (argv[i + 1] ?? "");
  };
  let fullReason = opt("--full");
  const base = fullReason ? undefined : resolveBase();
  if (!fullReason && !base) fullReason = "no merge base with origin/main";
  const changed = base ? changedFiles(base) : [];
  const packages = workspacePackages();
  const result = {
    base: base ?? null,
    changed: changed.length,
    ...plan({
      changed,
      packages,
      sources: () => packageSources(packages),
      withDependants: (seeds) => withDependants(seeds, base),
      fullReason,
    }),
  };

  const filesOut = opt("--files-out");
  if (filesOut !== undefined) {
    const existing = changed.filter((f) => existsSync(join(ROOT, f)));
    writeFileSync(filesOut, existing.map((f) => `${f}\0`).join(""));
  }

  process.stderr.write(
    `affected plan: ${result.full ? "FULL" : "affected only"} (${result.reasons.join("; ")})\n` +
      (result.full ? "" : `  packages: ${result.packages.join(" ") || "none"}\n`),
  );
  const kv = {
    full: result.full,
    packages: result.packages.join(" "),
    test: result.test.join(" "),
    test_db: result.testDb.join(" "),
    db: result.db,
    web: result.web,
    server: result.server,
    sandbox_agent: result.sandboxAgent,
    db_guard_files: DB_GUARD_FILES.join(" "),
  };
  if (argv.includes("--shell")) {
    // Package names are [@a-z0-9/-] only; quoted anyway.
    for (const [k, v] of Object.entries(kv)) {
      process.stdout.write(`KAIJU_PLAN_${k.toUpperCase()}='${String(v).replace(/'/g, "")}'\n`);
    }
  } else if (argv.includes("--github-output")) {
    const target = process.env.GITHUB_OUTPUT;
    if (!target) throw new Error("--github-output needs GITHUB_OUTPUT");
    appendFileSync(
      target,
      Object.entries(kv)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(""),
    );
  } else {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1])
  main(process.argv.slice(2));
