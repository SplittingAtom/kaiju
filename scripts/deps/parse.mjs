// Pure parsers for the dependency inventory (KOBE-1050). No I/O here: inventory.mjs reads the
// files and passes the text in, and parse.test.mjs covers each function.

/** Specifiers that point inside the repo, not at a registry. */
const LOCAL_SPEC = /^(workspace:|link:|file:|portal:)/;

/** Direct registry dependencies of one package.json, with the field they came from. */
export function parseManifest(text, dir) {
  const pkg = JSON.parse(text);
  const out = [];
  for (const [field, kind] of [
    ["dependencies", "prod"],
    ["devDependencies", "dev"],
    ["optionalDependencies", "optional"],
  ]) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      if (LOCAL_SPEC.test(spec)) continue;
      out.push({ ecosystem: "npm", name, declared: spec, kind, where: dir });
    }
  }
  return out;
}

const unquote = (s) => s.trim().replace(/^'(.*)'$/, "$1");

/**
 * Resolved versions of each importer's direct dependencies in pnpm-lock.yaml (v9, possibly
 * several YAML documents). Returns Map<importer, Map<name, version>>; peer suffixes are dropped.
 */
export function parsePnpmLockImporters(text) {
  const importers = new Map();
  let inImporters = false;
  let importer = null;
  let inDeps = false;
  let dep = null;
  for (const line of text.split("\n")) {
    if (line === "---" || /^\S/.test(line)) {
      inImporters = line === "importers:";
      importer = null;
      continue;
    }
    if (!inImporters) continue;
    let m;
    if ((m = /^ {2}(\S[^:]*):/.exec(line))) {
      importer = unquote(m[1]);
      if (!importers.has(importer)) importers.set(importer, new Map());
      inDeps = false;
    } else if ((m = /^ {4}(\w+):/.exec(line))) {
      inDeps = /^(dependencies|devDependencies|optionalDependencies)$/.test(m[1]);
    } else if (inDeps && (m = /^ {6}(\S.*):\s*$/.exec(line))) {
      dep = unquote(m[1]);
    } else if (inDeps && dep && (m = /^ {8}version:\s*(\S+)/.exec(line))) {
      importers.get(importer).set(dep, m[1].replace(/\(.*$/, ""));
    }
  }
  return importers;
}

/**
 * The `snapshots:` graph of pnpm-lock.yaml: Map<"name@version", Set<"name@version">> of each
 * package's dependencies and optional dependencies (peer suffixes dropped, links skipped).
 */
export function parsePnpmSnapshots(text) {
  const graph = new Map();
  let inSnap = false;
  let node = null;
  let inDeps = false;
  for (const line of text.split("\n")) {
    if (line === "---" || /^\S/.test(line)) {
      inSnap = line === "snapshots:";
      node = null;
      continue;
    }
    if (!inSnap) continue;
    let m;
    if ((m = /^ {2}(\S.*):\s*$/.exec(line))) {
      node = unquote(m[1]).replace(/\(.*$/, "");
      if (!graph.has(node)) graph.set(node, new Set());
      inDeps = false;
    } else if ((m = /^ {4}(\w+):/.exec(line))) {
      inDeps = /^(dependencies|optionalDependencies)$/.test(m[1]);
    } else if (node && inDeps && (m = /^ {6}(\S+?):\s*(\S+)/.exec(line))) {
      const version = m[2].replace(/\(.*$/, "");
      if (!/^(link|file):/.test(version))
        graph.get(node).add(`${unquote(m[1])}@${unquote(version)}`);
    }
  }
  return graph;
}

/** Number of distinct packages a package pulls in (itself excluded). */
export function transitiveCount(graph, root) {
  const seen = new Set([root]);
  const todo = [root];
  while (todo.length) {
    for (const dep of graph.get(todo.pop()) ?? []) {
      if (!seen.has(dep)) {
        seen.add(dep);
        todo.push(dep);
      }
    }
  }
  return graph.has(root) ? seen.size - 1 : null;
}

/** Direct dependencies resolved in an npm v2/v3 lockfile (the root package's own entries). */
export function parseNpmLockDirect(text) {
  const { packages = {} } = JSON.parse(text);
  const root = packages[""] ?? {};
  const names = Object.keys({ ...root.dependencies, ...root.devDependencies });
  return new Map(names.map((n) => [n, packages[`node_modules/${n}`]?.version ?? null]));
}

/** PEP 503 normalised name. */
export const normalisePy = (name) => name.toLowerCase().replace(/[-_.]+/g, "-");

/**
 * `name==version` pins of a requirements file. With `roots`, only pins whose `# via` block names
 * one of them (direct dependencies of that project in a uv/pip-compile lock) are returned;
 * without, every pin. Each pin carries the names in its `# via` block.
 */
export function parseRequirements(text, roots = null) {
  const pins = [];
  let cur = null;
  for (const line of text.split("\n")) {
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?\s*==\s*([^\s;\\]+)/.exec(line);
    const url = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*@\s*(\S+)/.exec(line);
    if (m || url) {
      cur = {
        name: normalisePy((m ?? url)[1]),
        version: m ? m[2] : versionFromUrl(url[2]),
        url: m ? null : url[2],
        via: [],
      };
      pins.push(cur);
      continue;
    }
    const via = /^\s*#\s*(?:via\s+)?(.*)$/.exec(line);
    if (cur && via && /^\s+#/.test(line)) {
      const v = via[1].trim();
      if (v && v !== "via") cur.via.push(v.replace(/^via\s+/, ""));
    }
  }
  if (!roots) return pins;
  const want = new Set(roots.map(normalisePy));
  return pins.filter((p) => p.via.some((v) => want.has(normalisePy(v))));
}

function versionFromUrl(url) {
  const m = /-(\d+(?:\.\d+)+)-py/.exec(url) ?? /\/v?(\d+(?:\.\d+)+)\//.exec(url);
  return m ? m[1] : null;
}

/** Base images of a Dockerfile: `ARG *IMAGE=ref` defaults and literal `FROM ref` lines. */
export function parseDockerfileImages(text) {
  const refs = [];
  for (const line of text.split("\n")) {
    const arg = /^ARG\s+\w*IMAGE\w*=(\S+)/.exec(line);
    const from = /^FROM\s+(?:--platform=\S+\s+)?([^\s$]\S*)/.exec(line);
    const ref = arg?.[1] ?? from?.[1];
    if (ref && ref !== "scratch") refs.push(splitImageRef(ref));
  }
  return refs;
}

/** `repo:tag@sha256:…` into its parts; docker.io/library/ dropped from the repository. */
export function splitImageRef(ref) {
  const [nameTag, digest = null] = ref.split("@");
  const slash = nameTag.lastIndexOf("/");
  const colon = nameTag.lastIndexOf(":");
  const hasTag = colon > slash;
  const repo = (hasTag ? nameTag.slice(0, colon) : nameTag).replace(
    /^docker\.io\/(library\/)?/,
    "",
  );
  return { repo, tag: hasTag ? nameTag.slice(colon + 1) : null, digest };
}

/** `uses: owner/repo[/path]@ref # vX` pins of a workflow or composite action (local ones skipped). */
export function parseActionUses(text) {
  const out = [];
  const re = /uses:\s*([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@([\w.-]+)(?:\s*#\s*(\S+))?/g;
  for (const m of text.matchAll(re)) {
    out.push({ name: m[1], ref: m[2], version: m[3] ?? m[2] });
  }
  return out;
}

/**
 * Rows of tools/license-check/inventory.yaml's `sections` (id, component, version, license,
 * use, section). A line-based reader for the file's fixed shape, so the script needs no YAML
 * package.
 */
export function parseInventoryRows(text) {
  const rows = [];
  const start = text.search(/^sections:/m);
  if (start < 0) return rows;
  let section = null;
  let row = null;
  for (const line of text.slice(start).split("\n")) {
    let m;
    if ((m = /^ {2}- id:\s*(\S+)/.exec(line))) section = m[1];
    else if ((m = /^ {6}- id:\s*(\S+)/.exec(line))) {
      row = { id: m[1], section };
      rows.push(row);
    } else if (row && (m = /^ {8}(component|version|license|use):\s*(.*)$/.exec(line))) {
      row[m[1]] = m[2].trim().replace(/^"(.*)"$/, "$1");
    }
  }
  return rows;
}

/**
 * Licence per component from THIRD_PARTY_LICENSES.md's tables: Map<lower-case name, licence>.
 * The first row for a name wins; `Name (\`pkg\`)` rows are also keyed by the backticked name.
 */
export function parseLicenseTables(text) {
  const map = new Map();
  for (const line of text.split("\n")) {
    if (!line.startsWith("| ") || line.startsWith("| ---") || line.startsWith("| Component"))
      continue;
    const cells = line.split(" | ").map((c) => c.replace(/^\|\s*|\s*\|$/g, "").trim());
    if (cells.length < 3) continue;
    const [component, , license] = cells;
    const keys = [component, ...[...component.matchAll(/`([^`]+)`/g)].map((m) => m[1])];
    for (const k of keys) {
      const key = k.toLowerCase();
      if (!map.has(key)) map.set(key, license);
      const py = normalisePy(key);
      if (!map.has(py)) map.set(py, license);
    }
  }
  return map;
}

/** Regex (git grep -E) matching an import or require of an npm package or its subpaths. */
export function importPattern(name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  return `(from[[:space:]]+|import[[:space:]]*\\(?[[:space:]]*|require\\([[:space:]]*)['"]${esc}(/[^'"]*)?['"]`;
}

/** Regex (git grep -E) matching a Python import of a module. */
export function pyImportPattern(module) {
  const esc = module.replace(/\./g, "\\.");
  return `^[[:space:]]*(import|from)[[:space:]]+${esc}([[:space:].]|$)`;
}

/** Number of versions released in the 365 days before `now` from a {version: isoDate} map. */
export function releasesInLastYear(times, now = Date.now()) {
  const since = now - 365 * 24 * 3600 * 1000;
  return Object.entries(times).filter(
    ([v, t]) => !/^(created|modified)$/.test(v) && Date.parse(t) >= since,
  ).length;
}

/** owner/repo of a GitHub URL in any of the usual npm / PyPI spellings, else null. */
export function githubRepo(url) {
  if (!url) return null;
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?]|$)/.exec(url);
  return m && m[1] !== "sponsors" ? `${m[1]}/${m[2]}` : null;
}

/** Major/minor/patch gap between two semver-ish versions: "major", "minor", "patch", "same" or "?". */
export function versionGap(current, latest) {
  const parse = (v) =>
    /(\d+)(?:\.(\d+))?(?:\.(\d+))?/
      .exec(String(v ?? ""))
      ?.slice(1)
      .map((x) => Number(x ?? 0));
  const a = parse(current);
  const b = parse(latest);
  if (!a || !b) return "?";
  if (a[0] !== b[0]) return a[0] < b[0] ? "major" : "same";
  // 0.x: a minor bump is breaking, call it major.
  if (a[1] !== b[1]) return a[1] < b[1] ? (a[0] === 0 ? "major" : "minor") : "same";
  if (a[2] !== b[2]) return a[2] < b[2] ? "patch" : "same";
  return "same";
}

/** Numeric comparison of the first three numbers in two version strings (for sorting tags). */
export function compareVersions(a, b) {
  const nums = (v) => (String(v).match(/\d+/g) ?? []).slice(0, 3).map(Number);
  const x = nums(a);
  const y = nums(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** A release tag that is not a stable public release (pre-release, enterprise build). */
export const unstableTag = (tag) =>
  /alpha|beta|rc\d*\b|-rc|nightly|ent-|canary|dev/i.test(tag ?? "");

/** Markdown table cell: pipes and newlines escaped. */
export const cell = (v) =>
  v === null || v === undefined || v === ""
    ? ""
    : String(v).replace(/\|/g, "\\|").replace(/\n/g, " ");
