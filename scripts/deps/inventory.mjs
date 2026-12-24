#!/usr/bin/env node
// Dependency inventory (KOBE-1050): every direct dependency Kaiju builds or ships with, its
// declared and resolved version, the latest release, licence, usage in the source tree and
// upstream health. Writes docs/reviews/dependency-inventory.{md,json}.
//
//   node scripts/deps/inventory.mjs              look up what the cache lacks (npm, PyPI, gh, OSV)
//   node scripts/deps/inventory.mjs --offline    cache only; nothing leaves the machine
//   node scripts/deps/inventory.mjs --refresh    ignore the cache's age and ask again
//   node scripts/deps/inventory.mjs --out <dir>  write somewhere else
//
// Sources: every package.json in the workspace (apps, services, packages, tools, charts, e2e,
// the sandbox's Pi), pnpm-lock.yaml and the npm lockfiles, the Python requirement files of the
// images and ci/orbit, Dockerfile base images, GitHub Actions pins, and the chart and cluster
// rows of tools/license-check/inventory.yaml. Licences come from THIRD_PARTY_LICENSES.md.
// Only public package and repository names leave the machine; the cache lives under
// $XDG_CACHE_HOME (default ~/.cache)/kaiju-deps-inventory.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  cell,
  githubRepo,
  importPattern,
  normalisePy,
  parseActionUses,
  parseDockerfileImages,
  parseInventoryRows,
  parseLicenseTables,
  parseManifest,
  parseNpmLockDirect,
  parsePnpmLockImporters,
  parsePnpmSnapshots,
  transitiveCount,
  parseRequirements,
  pyImportPattern,
  versionGap,
} from "./parse.mjs";
import {
  Cache,
  cachePath,
  githubInfo,
  mapLimit,
  npmInfo,
  osvAdvisories,
  pnpmAudit,
  pypiInfo,
} from "./health.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const git = (...args) =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });

/** Python requirement sources: which file pins, which file resolves, and whose direct deps count. */
const PY_SOURCES = [
  {
    where: "images/sandbox",
    direct: "images/sandbox/requirements.in",
    lock: "images/sandbox/requirements.txt",
  },
  {
    where: "images/orbit-eval, ci/orbit",
    direct: "images/orbit-eval/orbit-requirements.txt",
    lock: "ci/orbit/requirements.txt",
  },
  {
    where: "images/skill-scan",
    direct: "images/skill-scan/scanner-requirements.txt",
    lock: "images/skill-scan/requirements.txt",
  },
];

/** Python distribution name to the module it is imported as, where they differ. */
const PY_MODULES = {
  "python-docx": "docx",
  pillow: "PIL",
  "cisco-ai-skill-scanner": "skill_scanner",
  "inspect-ai": "inspect_ai",
};

/** GitHub repositories of the chart and cluster components (inventory.yaml rows). */
const COMPONENT_REPOS = {
  "agent-sandbox": "kubernetes-sigs/agent-sandbox",
  gvisor: "google/gvisor",
  kata: "kata-containers/kata-containers",
  k3s: "k3s-io/k3s",
  traefik: "traefik/traefik",
  helm: "helm/helm",
  "cert-manager": "cert-manager/cert-manager",
  cnpg: "cloudnative-pg/cloudnative-pg",
  postgres: "postgres/postgres",
  pgvector: "pgvector/pgvector",
  bifrost: "maximhq/bifrost",
  "llama-cpp": "ggml-org/llama.cpp",
  clamav: "Cisco-Talos/clamav",
  longhorn: "longhorn/longhorn",
  rancher: "rancher/rancher",
  tini: "krallin/tini",
};

function parseArgs(argv) {
  const opts = { offline: false, refresh: false, out: join(ROOT, "docs", "reviews") };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--offline") opts.offline = true;
    else if (argv[i] === "--refresh") opts.refresh = true;
    else if (argv[i] === "--out") opts.out = argv[++i];
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  return opts;
}

function trackedFiles(...globs) {
  return git("ls-files", "--", ...globs)
    .split("\n")
    .filter(Boolean);
}

/** npm dependencies of every workspace manifest, merged by name. */
function collectNpm() {
  const lock = parsePnpmLockImporters(read("pnpm-lock.yaml"));
  const npmLocks = {
    "e2e/browser": "e2e/browser/package-lock.json",
    "images/sandbox/pi": "images/sandbox/pi/package-lock.json",
  };
  const deps = new Map();
  for (const file of trackedFiles("package.json", "**/package.json")) {
    const dir = dirname(file) === "." ? "." : dirname(file);
    let resolved;
    if (npmLocks[dir] && existsSync(join(ROOT, npmLocks[dir])))
      resolved = parseNpmLockDirect(read(npmLocks[dir]));
    else resolved = lock.get(dir) ?? new Map();
    for (const d of parseManifest(read(file), dir)) {
      const cur = deps.get(d.name) ?? {
        ecosystem: "npm",
        name: d.name,
        declared: new Set(),
        resolved: new Set(),
        where: [],
        kinds: new Set(),
      };
      cur.declared.add(d.declared);
      const r = resolved.get(d.name);
      if (r) cur.resolved.add(r);
      cur.where.push(dir);
      cur.kinds.add(d.kind);
      deps.set(d.name, cur);
    }
  }
  // The package manager pinned by the root manifest's `packageManager`.
  const pm = /^(\S+)@([^+]+)/.exec(JSON.parse(read("package.json")).packageManager ?? "");
  if (pm)
    deps.set(pm[1], {
      ecosystem: "npm",
      name: pm[1],
      declared: new Set([pm[2]]),
      resolved: new Set([pm[2]]),
      where: ["."],
      kinds: new Set(["packageManager"]),
    });
  return [...deps.values()];
}

/** Top-level Python modules Kaiju's own code imports. */
function kaijuPyImports() {
  const mods = new Set();
  let out = "";
  try {
    out = git("grep", "-h", "-E", "^[[:space:]]*(import|from)[[:space:]]+[A-Za-z_]", "--", "*.py");
  } catch {
    return mods;
  }
  for (const line of out.split("\n")) {
    const m = /^\s*(?:import|from)\s+([A-Za-z_]\w*)/.exec(line);
    if (m) mods.add(m[1].toLowerCase());
  }
  return mods;
}

/** Python direct dependencies: the top-level pins, plus locked packages Kaiju code imports. */
function collectPython() {
  const imported = kaijuPyImports();
  const deps = new Map();
  for (const src of PY_SOURCES) {
    const lockPins = existsSync(join(ROOT, src.lock)) ? parseRequirements(read(src.lock)) : [];
    const lockVersion = new Map(lockPins.map((p) => [p.name, p.version]));
    const direct = parseRequirements(read(src.direct));
    const extra = lockPins.filter((p) =>
      imported.has((PY_MODULES[p.name] ?? p.name.replace(/-/g, "_")).toLowerCase()),
    );
    for (const p of [...direct, ...extra]) {
      const cur = deps.get(p.name) ?? {
        ecosystem: "PyPI",
        name: p.name,
        declared: new Set(),
        resolved: new Set(),
        where: [],
        kinds: new Set(["image"]),
      };
      if (p.url) {
        // Installed from a URL (Orbit's GitHub release wheel): no PyPI lookup, the repo instead.
        cur.url = p.url;
        cur.repo = githubRepo(p.url);
      }
      if (direct.includes(p))
        cur.declared.add(p.url ? `${p.version} (wheel URL)` : `==${p.version}`);
      else cur.declared.add("(locked)");
      cur.resolved.add(lockVersion.get(p.name) ?? p.version);
      if (!cur.where.includes(src.where)) cur.where.push(src.where);
      deps.set(p.name, cur);
    }
  }
  return [...deps.values()];
}

function collectImages() {
  const deps = new Map();
  for (const file of trackedFiles("**/Dockerfile", "Dockerfile", "**/Dockerfile.*")) {
    for (const img of parseDockerfileImages(read(file))) {
      const cur = deps.get(img.repo) ?? {
        ecosystem: "image",
        name: img.repo,
        declared: new Set(),
        resolved: new Set(),
        where: [],
        kinds: new Set(["base image"]),
      };
      cur.declared.add(img.tag ?? "latest");
      if (img.digest) cur.resolved.add(`${img.tag ?? ""}@${img.digest.slice(0, 19)}…`);
      if (!cur.where.includes(dirname(file))) cur.where.push(dirname(file));
      deps.set(img.repo, cur);
    }
  }
  return [...deps.values()];
}

function collectActions() {
  const deps = new Map();
  for (const file of trackedFiles(".github/**/*.yml", ".github/**/*.yaml")) {
    for (const a of parseActionUses(read(file))) {
      const cur = deps.get(a.name) ?? {
        ecosystem: "action",
        name: a.name,
        declared: new Set(),
        resolved: new Set(),
        where: [],
        kinds: new Set(["ci"]),
        uses: 0,
      };
      cur.declared.add(a.version);
      cur.resolved.add(a.ref.length === 40 ? `${a.ref.slice(0, 12)}…` : a.ref);
      cur.uses++;
      if (!cur.where.includes(file)) cur.where.push(file);
      deps.set(a.name, cur);
    }
  }
  return [...deps.values()];
}

function collectComponents() {
  return parseInventoryRows(read("tools/license-check/inventory.yaml"))
    .filter((r) => r.id !== "pi") // the npm row of images/sandbox/pi covers Pi
    .filter((r) => r.section === "chart" || ["node-image", "python-image", "tini"].includes(r.id))
    .map((r) => ({
      ecosystem: "component",
      name: r.id,
      title: r.component,
      declared: new Set([r.version ?? ""]),
      resolved: new Set(),
      where: [r.use ?? ""],
      kinds: new Set([r.section]),
      license: r.license,
      repo: COMPONENT_REPOS[r.id] ?? null,
    }));
}

/** Import sites (lines) and files of an npm package or Python module in tracked source. */
function usage(dep) {
  let pattern;
  let globs;
  if (dep.ecosystem === "npm") {
    if (dep.name.startsWith("@types/")) return null;
    pattern = importPattern(dep.name);
    globs = ["*.ts", "*.tsx", "*.mts", "*.js", "*.mjs", "*.cjs", "*.jsx"];
  } else if (dep.ecosystem === "PyPI") {
    pattern = pyImportPattern(PY_MODULES[dep.name] ?? dep.name.replace(/-/g, "_"));
    globs = ["*.py", "*.sh", "Dockerfile", "**/Dockerfile"];
  } else if (dep.ecosystem === "action") {
    return { sites: dep.uses, files: dep.where.length };
  } else return null;
  let out = "";
  try {
    out = git("grep", "-c", "-E", pattern, "--", ...globs);
  } catch {
    return { sites: 0, files: 0 };
  }
  const counts = out
    .split("\n")
    .filter(Boolean)
    .map((l) => Number(l.slice(l.lastIndexOf(":") + 1)));
  return { sites: counts.reduce((a, b) => a + b, 0), files: counts.length };
}

let snapshots = null;
/** Packages pulled in by an npm dependency's resolved version(s) in pnpm-lock.yaml. */
function transitive(d) {
  if (d.ecosystem !== "npm") return null;
  snapshots ??= parsePnpmSnapshots(read("pnpm-lock.yaml"));
  const counts = [...d.resolved]
    .map((v) => transitiveCount(snapshots, `${d.name}@${v}`))
    .filter((n) => n !== null);
  return counts.length ? Math.max(...counts) : null;
}

function licenceOf(dep, licences) {
  if (dep.license) return dep.license;
  const key = dep.name.toLowerCase();
  return licences.get(key) ?? licences.get(normalisePy(key)) ?? null;
}

async function addHealth(deps, cache) {
  await mapLimit(deps, 6, async (d) => {
    if (d.ecosystem === "npm") d.registry = await npmInfo(cache, d.name);
    else if (d.ecosystem === "PyPI" && !d.url) d.registry = await pypiInfo(cache, d.name);
    d.repo ??= d.registry?.repo ?? (d.ecosystem === "action" ? d.name : null);
  });
  const repos = [...new Set(deps.map((d) => d.repo).filter(Boolean))];
  const info = new Map();
  await mapLimit(repos, 4, async (r) => info.set(r, await githubInfo(cache, r)));
  for (const d of deps) d.github = d.repo ? info.get(d.repo) : null;

  const osv = await osvAdvisories(
    cache,
    deps
      .filter((d) => (d.ecosystem === "npm" || d.ecosystem === "PyPI") && !d.url)
      .flatMap((d) =>
        [...d.resolved].map((v) => ({ ecosystem: d.ecosystem, name: d.name, version: v })),
      ),
  );
  const pm = JSON.parse(read("package.json")).packageManager ?? "pnpm";
  const audit = (await pnpmAudit(cache, ROOT, ["npx", "-y", pm.split("+")[0]])) ?? {};
  for (const d of deps) {
    const ids = osv.byPackage.get(`${d.ecosystem}:${d.name}`) ?? [];
    d.advisories = ids.map((id) => ({ id, ...osv.details.get(id) }));
    d.transitiveAdvisories =
      d.ecosystem === "npm" ? (audit[d.name] ?? []).filter((a) => a.via) : [];
  }
}

function latestOf(d) {
  if (d.registry?.latest) return d.registry.latest;
  return d.github?.release?.tag ?? null;
}

function toRecord(d, licences) {
  const resolved = [...d.resolved];
  const latest = latestOf(d);
  // Actions and components: compare the declared tag (the resolved value is a SHA or empty).
  const current =
    d.ecosystem === "npm" || d.ecosystem === "PyPI"
      ? (resolved[0] ?? [...d.declared][0])
      : [...d.declared][0];
  return {
    name: d.name,
    title: d.title ?? null,
    ecosystem: d.ecosystem,
    kind: [...d.kinds].join(", "),
    where: d.where,
    declared: [...d.declared],
    resolved,
    latest,
    gap: latest ? versionGap(current, latest) : null,
    license:
      licenceOf(d, licences) ??
      (d.github?.license && d.github.license !== "NOASSERTION" ? d.github.license : null),
    usage: usage(d),
    transitive: transitive(d),
    lastRelease: d.registry?.lastRelease ?? d.github?.release?.at ?? null,
    releases12m: d.registry?.releases12m ?? null,
    maintainers: d.registry?.maintainers ?? null,
    deprecated: d.registry?.deprecated ?? null,
    repo: d.repo ?? null,
    stars: d.github?.stars ?? null,
    lastCommit: d.github?.pushed ?? null,
    archived: d.github?.archived ?? null,
    advisories: d.advisories ?? [],
    transitiveAdvisories: d.transitiveAdvisories ?? [],
  };
}

const day = (iso) => (iso ? iso.slice(0, 10) : "");

export function renderMarkdown(records, { generatedAt, offline }) {
  const lines = [
    "# Dependency inventory (generated)",
    "",
    `<!-- Generated by \`node scripts/deps/inventory.mjs\` (KOBE-1050). Do not edit by hand; re-run it. -->`,
    "",
    `Generated ${generatedAt}${offline ? " from the cache (--offline)" : ""}. ${records.length} direct dependencies. ` +
      "Usage is import sites / files in tracked source (blank: types, tools run from scripts, images, components); " +
      "Deps is how many packages it pulls in (pnpm-lock.yaml, all platforms). " +
      "Gap compares the resolved (or declared) version with the latest release; a 0.x minor counts as major. " +
      "Advisories: OSV ids for the resolved version; `+N` are findings `pnpm audit` reports through the package's own dependencies. " +
      "Review and verdicts: `docs/reviews/dependency-evaluation-2027-01.md`.",
    "",
  ];
  const sections = [
    ["npm", "npm packages (workspace, e2e, Pi)"],
    ["PyPI", "Python packages (images, ci/orbit)"],
    ["image", "Base images (Dockerfile FROM)"],
    ["component", "Chart and cluster components (tools/license-check/inventory.yaml)"],
    ["action", "GitHub Actions"],
  ];
  for (const [eco, title] of sections) {
    const rows = records.filter((r) => r.ecosystem === eco);
    if (!rows.length) continue;
    lines.push(`## ${title}`, "", `${rows.length} entries.`, "");
    lines.push(
      "| Name | Kind | Where | Declared | Resolved | Latest | Gap | Licence | Usage | Deps | Last release | Releases 12m | Maint. | Stars | Last commit | Advisories |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const r of rows) {
      const adv = r.advisories
        .map((a) => `${a.id}${a.severity ? ` (${a.severity.toLowerCase()})` : ""}`)
        .join(", ");
      const trans = r.transitiveAdvisories.length ? ` +${r.transitiveAdvisories.length}` : "";
      const flags = [r.deprecated ? "**deprecated**" : "", r.archived ? "**archived**" : ""]
        .filter(Boolean)
        .join(" ");
      lines.push(
        "| " +
          [
            `${r.title ? `${r.title} (\`${r.name}\`)` : `\`${r.name}\``}${flags ? ` ${flags}` : ""}`,
            r.kind,
            r.where.join(", "),
            r.declared.join(", "),
            r.resolved.join(", "),
            r.latest,
            r.gap === "same" ? "" : r.gap,
            r.license,
            r.usage ? `${r.usage.sites} / ${r.usage.files}` : "",
            r.transitive,
            day(r.lastRelease),
            r.releases12m,
            r.maintainers,
            r.stars,
            day(r.lastCommit),
            `${adv}${trans}`,
          ]
            .map(cell)
            .join(" | ") +
          " |",
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cache = new Cache(cachePath(), { offline: opts.offline, maxAgeDays: opts.refresh ? 0 : 3 });
  const licences = parseLicenseTables(read("THIRD_PARTY_LICENSES.md"));
  const deps = [
    ...collectNpm(),
    ...collectPython(),
    ...collectImages(),
    ...collectComponents(),
    ...collectActions(),
  ];
  await addHealth(deps, cache);
  cache.save();
  const records = deps
    .map((d) => toRecord(d, licences))
    .sort((a, b) => a.ecosystem.localeCompare(b.ecosystem) || a.name.localeCompare(b.name));
  const generatedAt = new Date().toISOString().slice(0, 10);
  mkdirSync(opts.out, { recursive: true });
  writeFileSync(
    join(opts.out, "dependency-inventory.json"),
    JSON.stringify({ generatedAt, records }, null, 2) + "\n",
  );
  writeFileSync(
    join(opts.out, "dependency-inventory.md"),
    renderMarkdown(records, { generatedAt, offline: opts.offline }) + "\n",
  );
  const by = (e) => records.filter((r) => r.ecosystem === e).length;
  process.stderr.write(
    `deps: ${records.length} direct dependencies (npm ${by("npm")}, PyPI ${by("PyPI")}, images ${by("image")}, components ${by("component")}, actions ${by("action")}) -> ${opts.out}\n`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    process.stderr.write(`deps: ${err.stack ?? err}\n`);
    process.exit(1);
  });
}
