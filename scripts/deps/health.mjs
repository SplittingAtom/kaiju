// Network lookups for the dependency inventory (KOBE-1050): latest version, release dates,
// maintainers, GitHub repository health and advisories. Every answer is cached on disk so a
// re-run (or `--offline`) does not ask again; requests run a few at a time.
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { compareVersions, githubRepo, releasesInLastYear, unstableTag } from "./parse.mjs";

const run = promisify(execFile);
const DAY = 24 * 3600 * 1000;
const OSV = "https://api.osv.dev";

export function cachePath() {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(base, "kaiju-deps-inventory", "cache.json");
}

export class Cache {
  constructor(path, { offline = false, maxAgeDays = 3 } = {}) {
    this.path = path;
    this.offline = offline;
    this.maxAge = maxAgeDays * DAY;
    try {
      this.data = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      this.data = {};
    }
  }
  /** Cached value, or `fetcher()` stored under `key` (null when offline and not cached). */
  async get(key, fetcher) {
    const hit = this.data[key];
    if (hit && (this.offline || Date.now() - hit.at < this.maxAge)) return hit.value;
    if (this.offline) return null;
    let value;
    try {
      value = await fetcher();
    } catch (err) {
      process.stderr.write(`deps: ${key}: ${String(err.message ?? err).split("\n")[0]}\n`);
      value = null;
    }
    this.data[key] = { at: Date.now(), value };
    return value;
  }
  save() {
    if (this.offline) return;
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.data));
  }
}

/** Runs `fn` over `items`, `limit` at a time, keeping order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

export async function npmInfo(cache, name) {
  return cache.get(`npm:${name}`, async () => {
    const { stdout } = await run(
      "npm",
      ["view", name, "version", "time", "maintainers", "repository.url", "deprecated", "--json"],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const j = JSON.parse(stdout);
    const time = j.time ?? {};
    return {
      latest: j.version,
      lastRelease: time[j.version] ?? null,
      releases12m: releasesInLastYear(time),
      maintainers: Array.isArray(j.maintainers) ? j.maintainers.length : j.maintainers ? 1 : null,
      repo: githubRepo(j["repository.url"]),
      deprecated: j.deprecated ?? null,
    };
  });
}

export async function pypiInfo(cache, name) {
  return cache.get(`pypi:${name}`, async () => {
    const j = await getJson(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
    const times = {};
    for (const [v, files] of Object.entries(j.releases ?? {})) {
      if (files.length) times[v] = files[0].upload_time_iso_8601;
    }
    // Source/repository links first: funding and docs links also point at GitHub.
    const urls = Object.entries(j.info.project_urls ?? {})
      .sort(([a], [b]) => Number(/source|repo|code/i.test(b)) - Number(/source|repo|code/i.test(a)))
      .map(([, u]) => u);
    return {
      latest: j.info.version,
      lastRelease: times[j.info.version] ?? null,
      releases12m: releasesInLastYear(times),
      maintainers: null,
      repo: urls.map(githubRepo).find(Boolean) ?? githubRepo(j.info.home_page),
      deprecated: j.info.yanked ? "yanked" : null,
    };
  });
}

/** Stars, last push, archived flag and latest release of a GitHub repository (gh CLI). */
export async function githubInfo(cache, repo) {
  if (!repo) return null;
  return cache.get(`gh3:${repo}`, async () => {
    const { stdout } = await run("gh", [
      "api",
      `repos/${repo}`,
      "--jq",
      "{stars: .stargazers_count, pushed: .pushed_at, archived: .archived, license: .license.spdx_id}",
    ]);
    const info = JSON.parse(stdout);
    try {
      // The newest stable release: `releases/latest` can name a pre-release or an enterprise tag.
      const rel = await run("gh", [
        "api",
        `repos/${repo}/releases?per_page=30`,
        "--jq",
        "[.[] | select(.draft | not) | select(.prerelease | not) | {tag: .tag_name, at: .published_at}]",
      ]);
      info.release =
        JSON.parse(rel.stdout)
          .filter((r) => !unstableTag(r.tag))
          .sort((a, b) => compareVersions(b.tag, a.tag))[0] ?? null;
    } catch {
      info.release = null;
    }
    return info;
  });
}

/** OSV advisory ids per `ecosystem:name@version`, one batched request per 500 packages. */
export async function osvAdvisories(cache, pkgs) {
  const todo = pkgs.filter((p) => p.version);
  const key = (p) => `osv:${p.ecosystem}:${p.name}@${p.version}`;
  const missing = todo.filter((p) => !(key(p) in cache.data) && !cache.offline);
  for (let i = 0; i < missing.length; i += 500) {
    const batch = missing.slice(i, i + 500);
    try {
      const res = await getJson(`${OSV}/v1/querybatch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          queries: batch.map((p) => ({
            package: { name: p.name, ecosystem: p.ecosystem },
            version: p.version,
          })),
        }),
      });
      batch.forEach((p, j) => {
        cache.data[key(p)] = {
          at: Date.now(),
          value: (res.results[j].vulns ?? []).map((v) => v.id),
        };
      });
    } catch (err) {
      process.stderr.write(`deps: OSV batch failed: ${err.message}\n`);
    }
  }
  const out = new Map();
  for (const p of todo) out.set(`${p.ecosystem}:${p.name}`, cache.data[key(p)]?.value ?? null);
  // Summaries and severities of the advisories found (few: fetched one by one, cached).
  const ids = [...new Set([...out.values()].flat().filter(Boolean))];
  const details = new Map();
  await mapLimit(ids, 4, async (id) => {
    const v = await cache.get(`osv-vuln:${id}`, async () => {
      const j = await getJson(`${OSV}/v1/vulns/${id}`);
      return {
        summary: j.summary ?? "",
        severity: j.database_specific?.severity ?? null,
        aliases: j.aliases ?? [],
      };
    });
    details.set(id, v);
  });
  return { byPackage: out, details };
}

/**
 * `pnpm audit --json` grouped by the workspace's direct dependency each finding comes through
 * (the first package after the importer in the finding's path). Null when the audit fails.
 */
export async function pnpmAudit(cache, root, pnpm = ["pnpm"]) {
  return cache.get("pnpm-audit", async () => {
    let stdout;
    try {
      ({ stdout } = await run(pnpm[0], [...pnpm.slice(1), "audit", "--json"], {
        cwd: root,
        maxBuffer: 64 * 1024 * 1024,
      }));
    } catch (err) {
      // pnpm audit exits non-zero when it finds something; the report is still on stdout.
      if (!err.stdout) throw err;
      stdout = err.stdout;
    }
    return summariseAudit(JSON.parse(stdout));
  });
}

/** The parts of a pnpm/npm audit report the inventory needs: per direct dependency, advisories. */
export function summariseAudit(report) {
  const byDirect = {};
  for (const adv of Object.values(report.advisories ?? {})) {
    for (const f of adv.findings ?? []) {
      for (const path of f.paths ?? []) {
        const parts = path.split(">");
        const direct = parts.length > 1 ? parts[1] : parts[0];
        const list = (byDirect[direct] ??= []);
        if (!list.some((a) => a.id === (adv.github_advisory_id ?? String(adv.id))))
          list.push({
            id: adv.github_advisory_id ?? String(adv.id),
            module: adv.module_name,
            severity: adv.severity,
            title: adv.title,
            via: parts.length > 2 ? parts.slice(1).join(" > ") : null,
          });
      }
    }
  }
  return byDirect;
}
