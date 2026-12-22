// Tests for the dependency inventory's parsers (KOBE-1050): node --test scripts/deps/parse.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  compareVersions,
  githubRepo,
  importPattern,
  parseActionUses,
  parseDockerfileImages,
  parseInventoryRows,
  parseLicenseTables,
  parseManifest,
  parseNpmLockDirect,
  parsePnpmLockImporters,
  parsePnpmSnapshots,
  parseRequirements,
  releasesInLastYear,
  splitImageRef,
  transitiveCount,
  unstableTag,
  versionGap,
} from "./parse.mjs";
import { summariseAudit } from "./health.mjs";

test("parseManifest keeps registry dependencies and skips workspace links", () => {
  const deps = parseManifest(
    JSON.stringify({
      dependencies: { zod: "^4.6.7", "@kaiju/db": "workspace:*" },
      devDependencies: { vitest: "^5.0.3", stub: "link:../stub" },
    }),
    "services/x",
  );
  assert.deepEqual(deps, [
    { ecosystem: "npm", name: "zod", declared: "^4.6.7", kind: "prod", where: "services/x" },
    { ecosystem: "npm", name: "vitest", declared: "^5.0.3", kind: "dev", where: "services/x" },
  ]);
});

const LOCK = `---
lockfileVersion: '9.0'

importers:

  .:
    packageManagerDependencies:
      pnpm:
        specifier: 12.8.1
        version: 12.8.1

---
lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      vitest:
        specifier: ^5.0.3
        version: 5.0.3(@types/node@24.19.2)

  apps/web:
    dependencies:
      '@assistant-ui/react':
        specifier: 0.15.38
        version: 0.15.38(react@19.3.1)
      zod:
        specifier: ^4.6.7
        version: 4.6.7

packages:

  zod@4.6.7:
    resolution: {integrity: sha512-x}

snapshots:

  '@assistant-ui/react@0.15.38(react@19.3.1)':
    dependencies:
      zod: 4.6.7
      react: 19.3.1
    optionalDependencies:
      '@x/opt': 1.0.0

  react@19.3.1: {}

  zod@4.6.7:
    dependencies:
      tiny: link:../tiny
`;

test("parsePnpmLockImporters reads each importer's resolved versions without peer suffixes", () => {
  const lock = parsePnpmLockImporters(LOCK);
  assert.equal(lock.get(".").get("vitest"), "5.0.3");
  assert.equal(lock.get(".").has("pnpm"), false, "packageManagerDependencies are not dependencies");
  assert.equal(lock.get("apps/web").get("@assistant-ui/react"), "0.15.38");
  assert.equal(lock.get("apps/web").get("zod"), "4.6.7");
});

test("parsePnpmSnapshots and transitiveCount walk the dependency graph", () => {
  const graph = parsePnpmSnapshots(LOCK);
  assert.deepEqual([...graph.get("@assistant-ui/react@0.15.38")].sort(), [
    "@x/opt@1.0.0",
    "react@19.3.1",
    "zod@4.6.7",
  ]);
  assert.equal(graph.get("zod@4.6.7").size, 0, "links are skipped");
  assert.equal(transitiveCount(graph, "@assistant-ui/react@0.15.38"), 3);
  assert.equal(transitiveCount(graph, "zod@4.6.7"), 0);
  assert.equal(transitiveCount(graph, "missing@1.0.0"), null);
});

test("parseNpmLockDirect resolves the root package's direct dependencies", () => {
  const lock = JSON.stringify({
    packages: {
      "": { dependencies: { a: "1.0.0" }, devDependencies: { b: "^2" } },
      "node_modules/a": { version: "1.0.0" },
      "node_modules/b": { version: "2.3.0" },
      "node_modules/a/node_modules/c": { version: "9.9.9" },
    },
  });
  assert.deepEqual(
    [...parseNpmLockDirect(lock)],
    [
      ["a", "1.0.0"],
      ["b", "2.3.0"],
    ],
  );
});

const REQS = `# header comment
anyio==4.14.2 \\
    --hash=sha256:aaa
    # via
    #   httpx
    #   orbit
Jupyter_Client==8.10.0
    # via inspect-ai
orbit @ https://github.com/o/orbit/releases/download/v1.0.3/orbit-1.0.3-py3-none-any.whl \\
    --hash=sha256:bbb
`;

test("parseRequirements reads pins, URL installs and their via blocks", () => {
  const pins = parseRequirements(REQS);
  assert.deepEqual(
    pins.map((p) => [p.name, p.version, p.via]),
    [
      ["anyio", "4.14.2", ["httpx", "orbit"]],
      ["jupyter-client", "8.10.0", ["inspect-ai"]],
      ["orbit", "1.0.3", []],
    ],
  );
  assert.match(pins[2].url, /orbit-1\.0\.3-py3-none-any\.whl$/);
  assert.deepEqual(
    parseRequirements(REQS, ["Orbit"]).map((p) => p.name),
    ["anyio"],
    "with roots, only their direct dependencies",
  );
});

test("parseDockerfileImages reads ARG defaults and literal FROM lines", () => {
  const refs = parseDockerfileImages(
    [
      "ARG NODE_IMAGE=node:24-slim@sha256:abc",
      "FROM ${NODE_IMAGE} AS build",
      "FROM docker.io/maximhq/bifrost:v2.6.0@sha256:def",
      "FROM scratch",
    ].join("\n"),
  );
  assert.deepEqual(refs, [
    { repo: "node", tag: "24-slim", digest: "sha256:abc" },
    { repo: "maximhq/bifrost", tag: "v2.6.0", digest: "sha256:def" },
  ]);
  assert.deepEqual(splitImageRef("ghcr.io/ggml-org/llama.cpp:server-b1@sha256:1"), {
    repo: "ghcr.io/ggml-org/llama.cpp",
    tag: "server-b1",
    digest: "sha256:1",
  });
  assert.deepEqual(splitImageRef("localhost:5000/x"), {
    repo: "localhost:5000/x",
    tag: null,
    digest: null,
  });
});

test("parseActionUses reads pinned actions and skips local ones", () => {
  const uses = parseActionUses(
    [
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      "      - uses: ./.github/actions/setup-kaiju",
      "        uses: actions/cache/restore@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
    ].join("\n"),
  );
  assert.deepEqual(uses, [
    {
      name: "actions/checkout",
      ref: "3d3c42e5aac5ba805825da76410c181273ba90b1",
      version: "v7.0.1",
    },
    {
      name: "actions/cache",
      ref: "55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      version: "55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
    },
  ]);
});

test("parseInventoryRows reads the sections' rows", () => {
  const rows = parseInventoryRows(
    [
      "npm:",
      "  title: x",
      "sections:",
      "  - id: chart",
      "    rows:",
      "      - id: bifrost",
      "        component: Bifrost model gateway (`maximhq/bifrost`)",
      "        version: v2.6.0, digest-pinned",
      "        license: Apache-2.0",
      '        use: "separate process"',
      "        link: https://example.test",
    ].join("\n"),
  );
  assert.deepEqual(rows, [
    {
      id: "bifrost",
      section: "chart",
      component: "Bifrost model gateway (`maximhq/bifrost`)",
      version: "v2.6.0, digest-pinned",
      license: "Apache-2.0",
      use: "separate process",
    },
  ]);
});

test("parseLicenseTables keys rows by name and backticked package", () => {
  const map = parseLicenseTables(
    [
      "| Component | Version | License (SPDX) | How used |",
      "| --- | --- | --- | --- |",
      "| zod | 4.6.7 | MIT | linked |",
      "| Lucide icons (`lucide-react`) | 1.55.0 | ISC | linked |",
      "| Jupyter_Client | 8.10.0 | BSD-3-Clause | bundled |",
      "| zod | 3.0.0 | Other | linked |",
    ].join("\n"),
  );
  assert.equal(map.get("zod"), "MIT", "first row wins");
  assert.equal(map.get("lucide-react"), "ISC");
  assert.equal(map.get("jupyter-client"), "BSD-3-Clause");
});

test("importPattern matches imports, re-exports, dynamic imports and requires of a package", () => {
  const re = new RegExp(importPattern("@aws-sdk/client-s3").replace(/\[\[:space:\]\]/g, "\\s"));
  for (const ok of [
    'import { S3 } from "@aws-sdk/client-s3";',
    "export * from '@aws-sdk/client-s3/dist';",
    'await import("@aws-sdk/client-s3")',
    'require( "@aws-sdk/client-s3")',
  ])
    assert.ok(re.test(ok), ok);
  assert.ok(!re.test('import x from "@aws-sdk/client-s3x"'));
  // git grep accepts it (0: matches, 1: none; a bad pattern exits 128).
  const { status } = spawnSync("git", [
    "grep",
    "-c",
    "-E",
    importPattern("zod"),
    "--",
    "package.json",
  ]);
  assert.ok(status === 0 || status === 1, `git grep exit ${status}`);
});

test("version helpers", () => {
  assert.equal(versionGap("4.13.19", "5.0.5"), "major");
  assert.equal(versionGap("0.15.38", "0.16.0"), "major", "0.x minor is breaking");
  assert.equal(versionGap("16.4.6", "16.5.3"), "minor");
  assert.equal(versionGap("1.7.14", "1.7.31"), "patch");
  assert.equal(versionGap("v2.6.0, digest-pinned", "transports/v2.9.2"), "minor");
  assert.equal(versionGap("chosen by the site", "v1.0.0"), "?");
  assert.deepEqual(
    ["v5.1.0", "v6.1.0", "v6.0.2"].sort((a, b) => compareVersions(b, a)),
    ["v6.1.0", "v6.0.2", "v5.1.0"],
  );
  assert.equal(githubRepo("git+https://github.com/colinhacks/zod.git"), "colinhacks/zod");
  assert.equal(githubRepo("https://github.com/sponsors/someone"), null);
  assert.equal(githubRepo("https://gitlab.com/x/y"), null);
  assert.ok(
    unstableTag("ent-v2.9.2-base") && unstableTag("v27.0.0-alpha.1") && !unstableTag("v2.9.2"),
  );
  const now = Date.parse("2026-12-22T00:00:00Z");
  assert.equal(
    releasesInLastYear(
      { created: "2020-01-01", "1.0.0": "2025-01-01T00:00:00Z", "1.1.0": "2026-06-01T00:00:00Z" },
      now,
    ),
    1,
  );
});

test("summariseAudit groups pnpm audit findings by the direct dependency they come through", () => {
  const byDirect = summariseAudit({
    advisories: {
      1: {
        github_advisory_id: "GHSA-1",
        module_name: "es-toolkit",
        severity: "high",
        title: "t",
        findings: [{ paths: ["apps__web>mermaid>es-toolkit", "apps__web>mermaid>x>es-toolkit"] }],
      },
      2: {
        github_advisory_id: "GHSA-2",
        module_name: "hono",
        severity: "low",
        title: "h",
        findings: [{ paths: ["services__server>hono"] }],
      },
    },
  });
  assert.deepEqual(byDirect.mermaid, [
    {
      id: "GHSA-1",
      module: "es-toolkit",
      severity: "high",
      title: "t",
      via: "mermaid > es-toolkit",
    },
  ]);
  assert.equal(byDirect.hono[0].via, null);
});
