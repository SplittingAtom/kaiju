#!/usr/bin/env node
// KOBE-1187: Kaiju's Site default skills are edited in the KaijuSiteSkills repository. Kaiju keeps a
// byte-exact copy of its skills/ at a fixed commit in services/server/builtin-skills, which the
// server image ships, so an image build needs no network for it and always has the same skills.
//
//   node scripts/site-skills.mjs check             the copy is the one the source file names
//   node scripts/site-skills.mjs check --remote    and the repository has it at that commit (CI)
//   node scripts/site-skills.mjs update [commit]   takes a commit of its main branch (default: newest)
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.env.KAIJU_SITE_SKILLS_ROOT ?? fileURLToPath(new URL("..", import.meta.url));
const COPY = "services/server/builtin-skills";
const SOURCE = path.join(ROOT, `${COPY}.source.json`);
const SHA = /^[0-9a-f]{40}$/;

const git = (cwd, args, env = {}) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

function withTemp(use) {
  const dir = mkdtempSync(path.join(tmpdir(), "site-skills-"));
  try {
    return use(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The git tree id of the copy as it is on disk: equal ids mean equal names, modes and bytes. */
const copyTree = () =>
  withTemp((dir) => {
    const env = { GIT_INDEX_FILE: path.join(dir, "index") };
    git(ROOT, ["add", "--all", "--force", "--", COPY], env);
    return git(ROOT, ["write-tree", `--prefix=${COPY}/`], env);
  });

/** Fetches `ref` of the repository into `dir`; returns its commit and the tree id of its skills/. */
function fetchSkills(dir, repository, ref, depth) {
  git(dir, ["init", "-q"]);
  git(dir, ["fetch", "-q", "--no-tags", ...depth, repository, ref]);
  return {
    commit: git(dir, ["rev-parse", "FETCH_HEAD"]),
    tree: git(dir, ["rev-parse", "FETCH_HEAD:skills"]),
  };
}

const fail = (message) => {
  process.stderr.write(`site-skills: ${message}\n`);
  process.exit(1);
};

const source = JSON.parse(readFileSync(SOURCE, "utf8"));
const [command, arg] = process.argv.slice(2);

if (command === "check") {
  if (!SHA.test(source.commit) || !SHA.test(source.tree)) fail(`${SOURCE} names no commit or tree`);
  if (copyTree() !== source.tree)
    fail(
      `${COPY} differs from ${source.repository} at ${source.commit}. Edit the skills there, then run: node scripts/site-skills.mjs update`,
    );
  if (arg === "--remote") {
    const remote = withTemp((dir) =>
      fetchSkills(dir, source.repository, source.commit, ["--depth=1"]),
    );
    if (remote.tree !== source.tree)
      fail(`${source.repository} at ${source.commit} has other skills than ${SOURCE} says`);
  }
  process.stdout.write(`site-skills: ok (${source.commit.slice(0, 12)})\n`);
} else if (command === "update") {
  if (arg !== undefined && !SHA.test(arg)) fail("give a full commit id, or none for the newest");
  withTemp((dir) => {
    const main = fetchSkills(dir, source.repository, "refs/heads/main", []);
    const commit = arg ?? main.commit;
    try {
      git(dir, ["merge-base", "--is-ancestor", commit, main.commit]);
    } catch {
      fail(`${commit} is not on the repository's main branch`);
    }
    const tree = git(dir, ["rev-parse", `${commit}:skills`]);
    git(dir, ["-c", "core.autocrlf=false", "checkout", "-q", commit, "--", "skills"]);
    rmSync(path.join(ROOT, COPY), { recursive: true, force: true });
    execFileSync("cp", ["-R", path.join(dir, "skills"), path.join(ROOT, COPY)]);
    writeFileSync(SOURCE, `${JSON.stringify({ ...source, commit, tree }, null, 2)}\n`);
    if (copyTree() !== tree) fail("the copy does not match what was fetched");
    process.stdout.write(`site-skills: ${COPY} is now ${commit}\n`);
  });
} else fail("usage: site-skills.mjs check [--remote] | update [commit]");
