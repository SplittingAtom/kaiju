import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Stand-ins for ripgrep and fd (neither is a dependency of the test machine). `rg` does a literal
 * substring search with ripgrep's `--json` output shape (`match` and, with `--context N`, `context`
 * events; paths as given, so `./a.txt` when searching `.`); a `--glob` without `/` matches file
 * names, one with `/` the path relative to the search root. `fd` prints the lines a
 * `FAKE_FD_OUTPUT` file lists that match its glob (the full path with `--full-path`, else the
 * name; `--ignore-case`; `--max-results`). Both append their arguments, and the search target
 * resolved against their working directory, to `FAKE_TOOL_LOG`, so a test can prove the routed
 * tool and Pi's own run the programs the same way.
 */
const GLOB_TO_REGEX = String.raw`function globToRegex(glob, flags) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "\\" && i + 1 < glob.length) { re += "\\" + glob[++i]; continue; }
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") { i++; re += "(?:.*/)?"; } else re += ".*";
      continue;
    }
    if (c === "*") { re += "[^/]*"; continue; }
    if (c === "?") { re += "[^/]"; continue; }
    re += /[.+^$()|{}[\]]/.test(c) ? "\\" + c : c;
  }
  return new RegExp("^" + re + "$", flags);
}`;

const RG = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
${GLOB_TO_REGEX}
const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const pattern = argv[sep + 1];
const target = argv[sep + 2];
if (process.env.FAKE_TOOL_LOG) fs.appendFileSync(process.env.FAKE_TOOL_LOG, "rg " + JSON.stringify(argv) + " in " + path.resolve(target) + "\\n");
const ignoreCase = argv.includes("--ignore-case");
const globIndex = argv.indexOf("--glob");
const glob = globIndex === -1 ? undefined : argv[globIndex + 1];
const contextIndex = argv.indexOf("--context");
const context = contextIndex === -1 ? 0 : Number(argv[contextIndex + 1]);
if (pattern === "FAIL") { process.stderr.write("rg: boom\\n"); process.exit(2); }
function files(p) {
  const info = fs.statSync(p);
  if (!info.isDirectory()) return [p];
  return fs.readdirSync(p).sort().flatMap((n) => files(path.join(p, n)).map((f) => p === "." ? "./" + f : f));
}
const matcher = glob === undefined ? undefined : globToRegex(glob);
let found = false;
for (const file of files(target)) {
  if (matcher) {
    const subject = glob.includes("/") ? path.relative(target, file) : path.basename(file);
    if (!matcher.test(subject)) continue;
  }
  const lines = fs.readFileSync(file, "utf8").split("\\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const hits = new Set();
  lines.forEach((line, i) => {
    const hay = ignoreCase ? line.toLowerCase() : line;
    if (hay.includes(ignoreCase ? pattern.toLowerCase() : pattern)) hits.add(i);
  });
  const shown = new Set();
  for (const i of hits) for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j++) shown.add(j);
  for (const i of [...shown].sort((a, b) => a - b)) {
    found = true;
    const type = hits.has(i) ? "match" : "context";
    console.log(JSON.stringify({ type, data: { path: { text: file }, line_number: i + 1, lines: { text: lines[i] + "\\n" } } }));
  }
}
process.exit(found ? 0 : 1);
`;

const FD = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
${GLOB_TO_REGEX}
const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const pattern = argv[sep + 1];
const target = argv[sep + 2];
if (process.env.FAKE_TOOL_LOG) fs.appendFileSync(process.env.FAKE_TOOL_LOG, "fd " + JSON.stringify(argv) + " in " + path.resolve(target) + "\\n");
const out = process.env.FAKE_FD_OUTPUT;
const maxIndex = argv.indexOf("--max-results");
const max = maxIndex === -1 ? Infinity : Number(argv[maxIndex + 1]) || Infinity;
const fullPath = argv.includes("--full-path");
const ignoreCase = argv.includes("--ignore-case") || pattern === pattern.toLowerCase();
const matcher = globToRegex(pattern, ignoreCase ? "i" : "");
const listed = out ? fs.readFileSync(out, "utf8").split("\\n").filter((l) => l !== "") : [];
const hits = listed.filter((l) => matcher.test(fullPath ? l.replace(/\\/$/, "") : path.basename(l)));
if (hits.length > 0) process.stdout.write(hits.slice(0, max).join("\\n") + "\\n");
process.exit(0);
`;

/** Writes executable `rg` and `fd` into a fresh `bin` directory under `root`; returns it. */
export async function writeFakeSearchTools(root: string): Promise<string> {
  const bin = path.join(root, "bin");
  await mkdir(bin, { recursive: true });
  for (const [name, source] of [
    ["rg", RG],
    ["fd", FD],
  ] as const) {
    const file = path.join(bin, name);
    await writeFile(file, source);
    await chmod(file, 0o755);
  }
  return bin;
}
