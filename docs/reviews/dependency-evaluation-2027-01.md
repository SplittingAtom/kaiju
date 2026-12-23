# Dependency evaluation, January 2027 (KOBE-1050)

Research and recommendations only: no dependency changes in this ticket. Switches and upgrades
become build tickets after Chris answers the questions at the end.

Date of research: 2026-12-22, `origin/main` at the time. Every number below (versions, release
dates, advisories, maintainers, stars, transitive counts, import sites) comes from the generated
inventory, [`dependency-inventory.md`](dependency-inventory.md) and
[`dependency-inventory.json`](dependency-inventory.json), written by
`node scripts/deps/inventory.mjs` (re-runnable; `--offline` reads only its cache, `--refresh`
asks again). Alternatives were looked up the same way (`npm view`, PyPI JSON, `gh api`).

**Division of work.** KOBE-1048 (PR #1014, `docs/reviews/component-usage-2026-12.md`) covers what
the main components (Pi, Bifrost, MCP SDK, assistant-ui, Next.js, Hono, Drizzle, better-auth,
CodeMirror, Postgres/CNPG/pgvector, agent-sandbox, gVisor, Prometheus, llama.cpp, the sandbox
Python stack) offer that Kaiju does not use, and new packages worth adding; it is not repeated
here. KOBE-1049 prunes dependencies that are **unused**; this report only judges dependencies
that are used (every row below has import sites or a build, CI or runtime role), so the two do
not collide. Where KOBE-1046 (Pi 1.10) and KOBE-1047 (Bifrost 2.9) already move a pin, this
report says so and stops.

## 1. Summary

- **148 direct dependencies:** 94 npm (workspace, `e2e/browser`, the sandbox's Pi), 17 Python
  (sandbox, Orbit eval, skill scanner), 3 base images, 21 chart and cluster components, 13 GitHub
  Actions.
- **Verdicts:** keep 142, consolidate 5 (four changes), replace 1. Kaiju's stack is mostly the
  best-in-class or the de-facto choice in its niche, with recent releases and several maintainers
  or a large organisation behind it; there is no case for a large swap.
- **What needs action is upgrades, not replacements:** one critical and three high advisories
  reach Kaiju's direct dependencies (pnpm, Next.js, better-auth, mermaid via es-toolkit), all
  fixed upstream by a patch or minor release. None is exploitable in the way Kaiju uses the
  package as far as the code shows, except Next.js, where the advisories hit the App Router and
  the proxy Kaiju uses: that one is urgent.
- **Licences:** every direct dependency is in the MIT/Apache/BSD/MPL family or an approved
  exception (matplotlib PSF, ClamAV GPL-2.0 optional, the llama.cpp image's Ubuntu packages,
  `nodemailer` MIT-0, `lucide-react`/`yaml` ISC). No alternative proposed below is outside the
  family; candidates that are (PyMuPDF AGPL, fpdf2 LGPL, `postgres` Unlicense, jszip dual GPL)
  are named and excluded.
- **Consolidation sweep** (section 5): validation, dates, UUIDs, YAML, zip, icons, HTTP clients
  and logging each have exactly one library already. The duplicates found are two MCP SDK
  versions, two `@simplewebauthn/server` versions, two DOM test environments and two Node.js
  lines.

## 2. Flagged first (ac-3)

### 2.1 Security advisories

From OSV (resolved versions of direct dependencies) and `pnpm audit` (findings through a direct
dependency's own dependencies). GHSA ids link to github.com/advisories.

| #   | Dependency (resolved)                                                                                     | Advisory                                                                                                                                           | Severity     | Fixed in            | Exposure in Kaiju                                                                                                                                                                                                                                    | Action                                                                                               |
| --- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| F1  | `next` 16.4.6                                                                                             | 8 advisories of the 16.5.2 security release (5 high, 3 moderate; repository advisories, not yet in the GHSA database, so `pnpm audit` misses them) | high         | 16.5.2 (16.5.3 out) | Real: App Router, route handlers and `proxy.ts` are what Kaiju uses (proxy authorisation bypass via duplicate query parameters, prefetch XSS, HEAD streaming DoS). Image optimisation is off (`images.unoptimized`) and Kaiju has no Server Actions. | Upgrade now, own ticket, before anything else. Also noted by KOBE-1048 [N1].                         |
| F2  | `pnpm` 12.8.1 (`packageManager`, Dockerfiles `PNPM_VERSION`)                                              | GHSA-jg5c-8mvg-5wph, global-virtual-store escape (path traversal outside the store)                                                                | critical     | 12.10.0             | Install-time only (dev machines, CI, image build stages); needs a malicious package in the tree. The workspace's `allowBuilds` policy lowers the odds but does not close it.                                                                         | Bump `packageManager`, the three `PNPM_VERSION` args and `pnpm/action-setup` together (S).           |
| F3  | `better-auth` 1.7.14 (also via `@better-auth/passkey`)                                                    | GHSA-q747-mqgr-4gh7, phone numbers claimable before verification                                                                                   | high         | 1.7.16              | None found: Kaiju does not enable the `phoneNumber` plugin (no `phoneNumber` in `services/` or `apps/`).                                                                                                                                             | Patch to 1.7.31 with the next auth change; 17 patch releases behind (KOBE-1048 [BA1]).               |
| F4  | `es-toolkit` 1.52.0 via `mermaid` 12.4.0                                                                  | GHSA-mc5p-3gj7-h877, `compat.template` compiles attacker-controlled options                                                                        | high         | es-toolkit 1.53.1   | Unlikely: needs mermaid to call `template` with attacker options; diagram text is member or model controlled, so not ruled out without reading mermaid's code.                                                                                       | `pnpm.overrides` `es-toolkit` `>=1.53.1` now (S); mermaid 13 later (major, needs the diagram tests). |
| F5  | `hono` 4.13.19 (also via `@hono/node-server`)                                                             | GHSA-fchq-xxfc-3c5m, AWS Lambda adapter Host header path confusion                                                                                 | low          | 4.13.26             | None: Kaiju runs on `@hono/node-server`, no Lambda adapter.                                                                                                                                                                                          | Patch with the next server change.                                                                   |
| F6  | `@opentelemetry/core` 2.0.0 via `@assistant-ui/react` → `assistant-cloud`                                 | GHSA-8988-4f7v-96qf, unbounded memory in W3C Baggage propagation                                                                                   | moderate     | 2.x later           | Browser bundle; assistant-cloud's exporter is not configured by Kaiju.                                                                                                                                                                               | Goes away with an assistant-ui upgrade (0.15.45 is out); nothing else to do.                         |
| F7  | dev-only: `minimatch`, `semver` via the ESLint stack; `esbuild` 0.18 via `drizzle-kit` → `@esbuild-kit/*` | GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, GHSA-3924-r96c-gp9w, GHSA-rfgr-cjwv-66j6, GHSA-67mh-4wv8-2f99                                            | moderate/low | upstream            | Never shipped; esbuild's dev-server issue needs `esbuild --serve`, which drizzle-kit does not run.                                                                                                                                                   | Pick up with routine ESLint and drizzle-kit bumps; no override needed.                               |

The Python direct dependencies have no OSV advisory at their pinned versions (KOBE-691 and
`scripts/osv-audit.mjs` already watch the full hashed locks).

### 2.2 Abandoned or quiet upstream

| Dependency                                                | Last release                     | Reading                                                                                                                                                                                                                                         | Verdict                     |
| --------------------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `busboy` 1.6.0 (server uploads)                           | 2022-04-19, 1 maintainer         | Unmaintained in practice; the Fastify organisation maintains the API-compatible fork `@fastify/busboy` (3.2.7, 2026-12-02, MIT).                                                                                                                | **Replace** (shortlist R1). |
| `@codemirror/lang-javascript`, `lang-json`, `lang-python` | GitHub repos archived 2026-04-15 | False alarm: CodeMirror moved to its own forge (code.haverbeke.berlin); every `@codemirror/*` package still releases (`@codemirror/view` 6.44.4 on 2026-12-22). The inventory script reads the npm `repository` URL, so these show as archived. | Keep.                       |
| `get-nonce` 1.0.1                                         | 2020-04-17                       | A 20-line module react-style-singleton reads for the CSP nonce (KOBE-469); pinned on purpose to the copy Radix uses.                                                                                                                            | Keep (done software).       |
| `clsx` 2.1.1, `class-variance-authority` 0.7.1            | 2024-04, 2024-11                 | Feature-complete, tiny, no open security issues; the shadcn defaults.                                                                                                                                                                           | Keep (done software).       |
| `react-markdown` 10.1.0, `remark-gfm` 4.0.1               | 2025-03, 2025-02                 | Stable ends of the unified ecosystem (remark/rehype releases continue).                                                                                                                                                                         | Keep; watch item W1.        |
| `openpyxl` 3.1.5, `python-docx` 1.2.0                     | 2024-06, 2025-06                 | Slow but alive (openpyxl on Heptapod); no advisories; still the standard for read+write `.xlsx` and `.docx`.                                                                                                                                    | Keep; watch item W2.        |
| `tini` 0.19.0 (Debian)                                    | 2020-04                          | Done software, Debian maintains the package.                                                                                                                                                                                                    | Keep.                       |

### 2.3 Licence risk

None new. The only non-family components are the existing approved exceptions (see
`THIRD_PARTY_LICENSES.md`). Alternatives considered and **excluded** for licence: PyMuPDF (AGPL),
fpdf2 (LGPL), `postgres` / postgres.js (Unlicense), `jszip` (MIT or GPL-3.0, fine in theory but
needless next to `fflate`), polars (MIT, but its PyPI metadata carries only a copyright line:
check before any adoption).

## 3. Ranked shortlist (ac-3)

Ranked by benefit for the effort. U = upgrade inside "keep" (flagged above); R = replace;
C = consolidate. Effort: S ≤ 2 days, M ≤ 1–2 weeks, L > 2 weeks.

| Rank | Item                                                                                                                   | Benefit                                                                                                                    | Effort | Risk                                                                                                                              |
| ---- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| 1    | **U1 Next.js 16.4.6 → 16.5.3** (F1)                                                                                    | Closes 8 advisories, 3 of them on paths Kaiju uses (proxy, App Router prefetch, HEAD streaming)                            | S      | Low: minor release; web unit suite + gate1 browser specs                                                                          |
| 2    | **U2 pnpm 12.8.1 → 12.30.x** (F2)                                                                                      | Closes a critical install-time advisory on every machine that installs Kaiju                                               | S      | Low: lockfile format unchanged within 12.x; check `allowBuilds` and `ignoredOptionalDependencies` still behave                    |
| 3    | **U3 overrides and patches: es-toolkit ≥1.53.1, better-auth 1.7.31, hono ≥4.13.26** (F3–F5)                            | Clears the remaining high/low findings                                                                                     | S      | Low; better-auth patches touch sign-in: run the auth DB tests and the SSO/passkey browser specs                                   |
| 4    | **R1 `busboy` → `@fastify/busboy`**                                                                                    | Maintained fork, same streaming API, one import (`services/server/src/uploads/parse.ts`)                                   | S      | Low: same API; upload limits tests already exist                                                                                  |
| 5    | **C1 Node.js 22 → 24 in the sandbox image**                                                                            | One Node line everywhere (services and web are on 24); Node 22 leaves maintenance on 2027-04-30                            | S–M    | Medium: Pi and `kaiju-sandbox-agent` run there; `images/sandbox/test-image.sh` + an agent run on gate1                            |
| 6    | **C2 One MCP SDK version** (`apps/web` dev 2.3.1 → the mcp-proxy's 2.5.0, later 2.6.0 together)                        | One copy of `@modelcontextprotocol/client`/`core` in the lockfile; the ext-apps interop test exercises the SDK Kaiju ships | S      | Low: test-only in web                                                                                                             |
| 7    | **C3 One `@simplewebauthn/server`**                                                                                    | Server imports only `helpers` from 14.0.3 while `@better-auth/passkey` brings 13.3.3: two copies of the WebAuthn verifier  | S      | Low: align the direct pin with better-auth's (or move to 14 when better-auth does)                                                |
| 8    | **U4 Playwright 1.55.1 → 1.66** (`e2e/browser`)                                                                        | 11 minors behind; newer Chromium for the gate specs                                                                        | S      | Low–medium: snapshot and timing changes in specs                                                                                  |
| 9    | **U5 cluster pins: agent-sandbox v1.0.4 → v1.0.15, gVisor script default → the nodes' release, k3s CI v1.34.6 → 1.37** | Fixes KOBE-1048 [AS1] lists; CI tests what production runs (KOBE-1048 [GV1])                                               | M      | Medium: cluster prerequisites; one at a time on k3d CI then gate1                                                                 |
| 10   | **C4 One DOM test environment** (11 axe tests on `jsdom`, 396 on `happy-dom`)                                          | −28 dev packages; one environment's quirks to know                                                                         | S–M    | Medium: axe-core supports jsdom officially; on happy-dom some rules may report differently. Try; keep jsdom if axe results change |

Watch items, not recommended now:

- **W1 `streamdown`** (Vercel, Apache-2.0, 2.8.4, 20 releases in 12 months) instead of
  `react-markdown` + `remark-gfm`: made for streaming model output (closes unterminated
  markdown mid-stream) and bundles GFM, code highlighting and mermaid. Kaiju already handles
  streaming and has its own mermaid and CSP-nonce wiring, and streamdown pulls Shiki and KaTeX.
  Spike only if members report markdown flicker while streaming.
- **W2 `xlsxwriter` (BSD-2) + `python-calamine` (MIT)** next to `openpyxl` if openpyxl stops
  releasing: faster writes and reads, but two packages for one job, so not now.
- **W3 Biome or oxlint/oxfmt** instead of ESLint + typescript-eslint + Prettier (six packages,
  ~100 transitive): 10–50× faster lint/format. Kaiju relies on typed rules
  (`typescript-eslint` strict, typed files in services and packages) and custom
  `no-restricted-imports` guards (KOBE-694, KOBE-720); Biome's and oxlint's type-aware linting
  cover only part of that. It matters only when TypeScript 7 does (see Q5).
- **W4 Hono 5** (ESM only, smaller, `defineHandler()`), **mermaid 13**, **pyarrow 27**,
  **nodemailer 11**, **OpenTelemetry JS 0.303**: majors with no pull for Kaiju yet; take them
  with Dependabot as their tests allow (Hono 5 is KOBE-1048 [H1]).

### Migration outlines

- **U1 Next.js.** Bump `next` to 16.5.3; run `pnpm --filter
@kaiju/web test` and build; check `proxy.ts` behaviour with duplicate query parameters (new
  test: the proxy must see the same value the route sees); gate1 deploy and the browser specs.
  Guide: none (no user-visible change). Release note: none.
- **U2 pnpm.** Bump `packageManager`, `ARG PNPM_VERSION` in `services/Dockerfile`,
  `apps/web/Dockerfile`, `images/sandbox/Dockerfile`; `pnpm install` (lockfile should not change;
  if it does, review); `pnpm images:check`; update `THIRD_PARTY_LICENSES.md` row via
  `pnpm licenses:update`.
- **U3 overrides.** `pnpm.overrides` (or the workspace `overrides`) `es-toolkit: ">=1.53.1"`;
  bump `better-auth`, `@better-auth/passkey` to 1.7.31 and `hono` to the latest 4.13.x; run auth
  DB tests (`services/server` `test:db` for auth), SSO/passkey browser specs on gate1.
- **R1 busboy.** Swap the import in `services/server/src/uploads/parse.ts` (`@fastify/busboy`
  exports the same factory; check `limits`, `fileSize` truncation events and the `close`/`finish`
  event name), drop `busboy` and `@types/busboy` (the fork ships types), `pnpm licenses:update`.
  Tests: the upload parse and size-limit tests.
- **C1 Node 24 in the sandbox.** Change `NODE_IMAGE` in `images/sandbox/Dockerfile` to the
  digest-pinned `node:24-trixie-slim`; check Pi 1.10's `engines`; run
  `images/sandbox/test-image.sh`, the sandbox-agent tests and an agent run on gate1 (kernel,
  notebooks, MCP, egress); update `CLAUDE.md` ("Node 22") and the inventory row `node-image`.
- **C2 MCP SDK.** Bump `apps/web` devDependencies `@modelcontextprotocol/client` and `core` to
  the mcp-proxy's version; run `host-bridge.interop.test.ts`; from then on bump the SDK in one PR
  for both packages.
- **C3 simplewebauthn.** Pin `services/server`'s `@simplewebauthn/server` to the version
  `@better-auth/passkey` resolves (13.3.x today), or re-export the helper from better-auth if it
  exposes one; run `webauthn-flags` tests and the passkey browser spec.
- **C4 DOM environment.** Switch the 11 `@vitest-environment jsdom` files to happy-dom one by one;
  compare axe results (`*-axe.test.tsx`) before and after; if any rule differs, keep jsdom for the
  axe files only and stop.

## 4. Competitive analysis (ac-2)

One row per used direct dependency or family. Data for the current choice is in the generated
inventory; alternatives' data (latest, licence, last release, releases in 12 months, maintainers)
was looked up on 2026-12-22. "Keep" with a one-line reason where the choice is trivial or
clearly best-in-class.

### 4.1 Web (apps/web)

| Dependency                                                                  | Alternatives (licence, latest, last release, releases/12 m, maintainers)                            | Verdict                                                                                                                                                                                                                                                                |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `next` 16.4.6 (111 import sites)                                            | Vite + React Router 7 (MIT), TanStack Start (MIT)                                                   | **Keep**, upgrade U1. Standalone output, proxy and route handlers are all Kaiju uses; a framework swap is L with no user benefit.                                                                                                                                      |
| `react`, `react-dom` 19.3.1                                                 | none credible                                                                                       | **Keep**: the platform.                                                                                                                                                                                                                                                |
| `@assistant-ui/react` 0.15.38 (79 sites, 126 transitive)                    | Vercel AI SDK UI `@ai-sdk/react` (Apache-2.0), CopilotKit (MIT), own components                     | **Keep**: ExternalStoreRuntime fits Kaiju's own event stream (KOBE-32); KOBE-1048 [U1, U2] lists unused parts. Its `assistant-cloud` dependency drags OpenTelemetry 2.0 (F6) into the browser bundle: ask upstream to make it optional.                                |
| `radix-ui` 1.8.1 (42 sites)                                                 | `@base-ui/react` 1.10.0 (MIT, 2026-12-18, 11 releases/12 m, 8 maintainers), React Aria (Apache-2.0) | **Keep**: Base UI is the Radix authors' successor and is now 1.x, but the shadcn components and the CSP nonce wiring (`get-nonce`) are built on Radix; a swap is M–L for no member-visible gain. Revisit if Radix releases slow down (99 releases in 12 months today). |
| `lucide-react` 1.77.0 (132 sites)                                           | `@phosphor-icons/react` (MIT, last release 2025-05), Heroicons (MIT)                                | **Keep**: best maintained (114 releases/12 m), tree-shaken; the one icon set (plus vendored LobeHub SVGs, which are data, not a package).                                                                                                                              |
| `tailwindcss`, `@tailwindcss/postcss` 4.3.5, `postcss`, `tw-animate-css`    | UnoCSS (MIT), Panda CSS (MIT)                                                                       | **Keep**: Tailwind 4 is the base of the theming presets (TH1–TH12); `tw-animate-css` is the shadcn v4 animation set.                                                                                                                                                   |
| `clsx`, `tailwind-merge`, `class-variance-authority` (`cn()` + 2 cva sites) | `tailwind-variants` 4.1.0 (MIT, 2026-11-26) would replace cva + merge                               | **Keep**: the three are the shadcn convention and tiny; cva is done software. Not a consolidation worth a PR.                                                                                                                                                          |
| `@codemirror/*` (12 packages, view 16 sites)                                | Monaco (`monaco-editor` 0.58.0, MIT): heavier, worker-based, weak mobile                            | **Keep**: CodeMirror 6 is lighter, modular and accessible; the archived-repo flag is the forge move (2.2).                                                                                                                                                             |
| `@tanstack/react-virtual` 3.14.34                                           | `react-window` 2.5.7 (MIT, 1 maintainer)                                                            | **Keep**: headless, more maintainers, dynamic row heights.                                                                                                                                                                                                             |
| `react-markdown` 10.1.0, `remark-gfm` 4.0.1                                 | `streamdown` 2.8.4 (Apache-2.0), `markdown-to-jsx` 9.12.0 (MIT, 1 maintainer)                       | **Keep**; W1. react-markdown renders to React without `dangerouslySetInnerHTML`, which is why Kaiju needs no sanitizer.                                                                                                                                                |
| `mermaid` 12.4.0 (114 transitive)                                           | none with the same diagram coverage                                                                 | **Keep**; override F4; mermaid 13 later (W4). Lazy-loaded.                                                                                                                                                                                                             |
| `pdfjs-dist` 6.5.438                                                        | `react-pdf` (MIT) wraps pdf.js; PDFium WASM builds                                                  | **Keep**: the reference renderer (KOBE-801).                                                                                                                                                                                                                           |
| `fflate` 0.8.3 (web and server, 75 sites)                                   | `jszip` (MIT or GPL-3.0), `@zip.js/zip.js` (BSD-3-Clause)                                           | **Keep**: fastest, smallest, streaming, one library on both sides.                                                                                                                                                                                                     |
| `yaml` 2.9.1 (7 packages, 53 sites)                                         | `js-yaml` 5.6.1 (MIT, 1 maintainer)                                                                 | **Keep**: YAML 1.2, comments and documents preserved (agent files, guide front matter); one YAML library across the repo.                                                                                                                                              |
| `zod` 4.6.7 (12 packages, 490 sites)                                        | `valibot` 1.6.0 (MIT)                                                                               | **Keep**: the validation library everywhere; Standard Schema lets MCP ext-apps take it directly.                                                                                                                                                                       |
| `get-nonce` 1.0.1                                                           | —                                                                                                   | **Keep** (2.2).                                                                                                                                                                                                                                                        |
| `better-auth`, `@better-auth/passkey` (web client)                          | see 4.2                                                                                             | **Keep**.                                                                                                                                                                                                                                                              |

### 4.2 Server and services

| Dependency                                                           | Alternatives                                                                                                               | Verdict                                                                                                                                                                                                                                                                    |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `hono` 4.13.19 + `@hono/node-server` (311 sites)                     | Fastify 5.12.10 (MIT, 5 maintainers), Express 5 (MIT)                                                                      | **Keep**: the most used web framework in the repo, fast, Web-standard `Request`/`Response`; one maintainer on npm but a large contributor base (33 k stars, 80 releases/12 m). Patch F5; Hono 5 is W4.                                                                     |
| `pg` 8.23.1 (225 sites)                                              | `postgres` (Unlicense: **excluded**), `@neondatabase/serverless` (MIT, not for self-hosted)                                | **Keep**: the reference driver; LISTEN/NOTIFY and `SET LOCAL` inside `withTeam()` are built on it.                                                                                                                                                                         |
| `drizzle-orm` 0.45.3 + `drizzle-kit` 0.31.11 (303 sites)             | Kysely 0.29.10 (MIT; already in the lockfile through better-auth's adapter), Prisma (Apache-2.0; own engine, poor RLS fit) | **Keep**: RLS migrations, the probe suite and 200+ files depend on it; drizzle 1.0 is still beta (KOBE-1048 [D1]). Kysely is the only credible swap and would be L for no member gain.                                                                                     |
| `zod`                                                                | see 4.1                                                                                                                    | **Keep**.                                                                                                                                                                                                                                                                  |
| `@cfworker/json-schema` 4.1.1                                        | `ajv` 8.20.0 (MIT)                                                                                                         | **Keep**: validates MCP App and tool JSON Schemas from upstream servers in a worker pool (`apps/validate-pool.ts`); it interprets schemas, while ajv generates and runs code from them, which Kaiju avoids for untrusted schemas. 1 maintainer, but 20 M weekly downloads. |
| `pino` 10.4.0 (201 sites)                                            | `winston` (MIT), `consola` (MIT)                                                                                           | **Keep**: fastest JSON logger, the one logger in every service.                                                                                                                                                                                                            |
| `ws` 8.23 (server and sandbox-agent)                                 | Node's built-in `WebSocket` (client only, no custom headers), `uWebSockets.js` (Apache-2.0, native)                        | **Keep**: the server side needs `ws`; the sandbox agent sends an `Authorization` header, a frame size cap and a handshake timeout, which the built-in client cannot.                                                                                                       |
| `undici` 8.12 (mcp-proxy)                                            | Node's bundled fetch (no custom `connect` lookup)                                                                          | **Keep**: the mcp-proxy needs undici's `Agent` with its own DNS lookup for the address policy (KOBE-694).                                                                                                                                                                  |
| `@modelcontextprotocol/client` 2.5.0 (+ `server` in tests)           | none: the reference SDK                                                                                                    | **Keep**; C2.                                                                                                                                                                                                                                                              |
| `@aws-sdk/client-s3` + `@aws-sdk/lib-storage` 3.1194 (65 transitive) | `minio` 8.0.7 (Apache-2.0, 1 release/12 m), `aws4fetch` 1.0.20 (MIT, last release 2024-08)                                 | **Keep**: works against MinIO, SeaweedFS and AWS, multipart through `lib-storage`; both alternatives are less maintained and would need hand-written multipart. Footprint is the only cost.                                                                                |
| `@kubernetes/client-node` 2.0.2 (63 transitive)                      | `@kubernetes/client-node` is the official client; hand-rolled fetch against the API                                        | **Keep**: official, Apache-2.0; the undici override already handles its advisory pin.                                                                                                                                                                                      |
| `better-auth` 1.7.14 + `@better-auth/passkey` (23 sites)             | Auth.js (ISC), Lucia (deprecated), Ory Kratos (Apache-2.0, separate service)                                               | **Keep**: admin, bearer, JWT, passkey, SSO and 2FA plugins in one library; 152 releases in 12 months. Patch F3.                                                                                                                                                            |
| `@simplewebauthn/server` 14.0.3                                      | —                                                                                                                          | **Consolidate** (C3).                                                                                                                                                                                                                                                      |
| `openid-client` 6.9.1                                                | better-auth's own `genericOAuth`/SSO plugin                                                                                | **Keep**: Kaiju's SSO discovery and claim checks are built on it (`services/server/src/sso/`); by panva, the reference OIDC client. Single maintainer, but the de-facto standard.                                                                                          |
| `isomorphic-git` 1.44.2 (14 sites, 54 transitive)                    | `simple-git` 4.3.0 (MIT; shells out to `git`), `nodegit` (native)                                                          | **Keep**: pure JS works in the non-root server image with no git binary; workspace git (KOBE-757..769) is built on it.                                                                                                                                                     |
| `diff` 9.0.0                                                         | `fast-diff`, `diff-match-patch` (Apache-2.0)                                                                               | **Keep**: jsdiff, BSD-3-Clause, line/word diffs and patches. (Web uses `@codemirror/merge` for editor diffs: a different job.)                                                                                                                                             |
| `busboy` 1.6.0                                                       | `@fastify/busboy` 3.2.7 (MIT)                                                                                              | **Replace** (R1).                                                                                                                                                                                                                                                          |
| `nodemailer` 10.6.0                                                  | none credible for SMTP                                                                                                     | **Keep**: MIT-0, the standard; 11.x is W4.                                                                                                                                                                                                                                 |
| `tldts` 7.4.19                                                       | `psl` (MIT, last release 2024-12)                                                                                          | **Keep**: maintained, fast public-suffix parsing for the address policy.                                                                                                                                                                                                   |
| `@opentelemetry/*` (8 packages, `packages/telemetry`)                | `prom-client` (Apache-2.0) for metrics only                                                                                | **Keep**: one SDK for traces and metrics (KOBE-863); the exporters' 0.x majors move monthly, take them together.                                                                                                                                                           |

### 4.3 Tooling and tests

| Dependency                                                                                   | Alternatives                                               | Verdict                                                                                                                  |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `typescript` ~6.0.3                                                                          | —                                                          | **Keep** at 6.0: `typescript-eslint` 8.77 still declares `typescript <6.1.0` (Q5).                                       |
| `eslint`, `@eslint/js`, `typescript-eslint`, `globals`, `eslint-config-prettier`, `prettier` | Biome 2.6.12 (MIT/Apache-2.0), oxlint 1.99.0 (MIT) + oxfmt | **Keep**; W3.                                                                                                            |
| `turbo` 2.11                                                                                 | Nx 24 (MIT)                                                | **Keep**: the affected-only plan (KOBE-927) and CI caching are built on it.                                              |
| `vitest` 5.0.3 (2214 sites)                                                                  | Jest (MIT), `node:test`                                    | **Keep**: native ESM/TS, the test runner everywhere.                                                                     |
| `happy-dom` 21, `jsdom` 31                                                                   | each other                                                 | **Consolidate** (C4): `jsdom` is the one to drop if axe agrees.                                                          |
| `@testing-library/react`, `user-event`, `dom`                                                | —                                                          | **Keep**: the standard; `dom` is the peer of the other two.                                                              |
| `axe-core` 4.14 (MPL-2.0)                                                                    | —                                                          | **Keep**: the accessibility engine.                                                                                      |
| `@playwright/test` 1.55.1 (e2e)                                                              | Cypress (MIT)                                              | **Keep**; U4.                                                                                                            |
| `drizzle-kit`, `jose`, `@levischuck/tiny-cbor` (dev)                                         | —                                                          | **Keep**: migrations; test signing of JWTs and WebAuthn attestations.                                                    |
| `pnpm` 12.8.1                                                                                | npm, Yarn 4 (BSD-2)                                        | **Keep**; U2. pnpm's `allowBuilds`, `minimumReleaseAge` and `pnpm deploy` are part of the supply-chain and image policy. |
| `@types/*` (6 packages)                                                                      | —                                                          | **Keep**: types only. `@types/node` stays on the Node 24 line (latest is 26).                                            |

### 4.4 Python (sandbox, Orbit eval, skill scanner)

| Dependency                                                  | Alternatives                                                                      | Verdict                                                                                                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pandas` 3.1.2, `numpy` 2.5.5                               | polars (MIT; check metadata, 2.3)                                                 | **Keep**: what agents and members expect to write; DuckDB already covers fast SQL. Adding polars is a KOBE-1048-style "add" question, not a replacement. |
| `duckdb` 2.0.1, `pyarrow` 26.0.1                            | —                                                                                 | **Keep**: best-in-class; pyarrow 27 is W4.                                                                                                               |
| `matplotlib` 3.11.2                                         | plotly (MIT), altair (BSD-3)                                                      | **Keep**: static charts for files and notebooks; interactive charts are KOBE-1048 section 4.                                                             |
| `openpyxl` 3.1.5                                            | `xlsxwriter` 3.3.7 (BSD-2, write only), `python-calamine` 0.11.0 (MIT, read only) | **Keep**; W2.                                                                                                                                            |
| `python-docx` 1.2.0                                         | —                                                                                 | **Keep**: the only family-licensed `.docx` writer.                                                                                                       |
| `reportlab` 5.1.3                                           | WeasyPrint 70 (BSD-3; needs Pango/Cairo system libs), fpdf2 (LGPL: **excluded**)  | **Keep**: pure-Python PDF generation, no system libraries in the image.                                                                                  |
| `pypdf` 7.4.0                                               | pdfplumber 0.11.11 (MIT; table extraction), PyMuPDF (AGPL: **excluded**)          | **Keep**; pdfplumber would be an addition (KOBE-1048 section 4), not a replacement.                                                                      |
| `ipykernel`, `jupyter_client`, `nbformat`, `ipython`        | —                                                                                 | **Keep**: the notebook kernel (KOBE-464); no alternative implements the Jupyter protocol.                                                                |
| `orbit` 1.0.3 (wheel URL), `inspect-ai` 0.3.263, `pydantic` | —                                                                                 | **Keep**. Orbit 2.2.0 is out (major) and inspect-ai is 35 patches behind: Q4.                                                                            |
| `cisco-ai-skill-scanner` 2.2.1                              | none family-licensed with the same coverage                                       | **Keep**; 2.3.4 is out: bump with its hashed lock refresh (S).                                                                                           |

### 4.5 Base images, chart and cluster components, Actions

| Dependency                                                                                                           | Alternatives                                                              | Verdict                                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node` 24-slim (services, web), `node` 22-trixie-slim (sandbox)                                                      | Distroless Node (Apache-2.0), Chainguard (images free only at latest)     | **Consolidate** on Node 24 (C1). Slim Debian stays: the sandbox needs a shell and apt packages; distroless for the services is a hardening question, not a dependency one. |
| `python` 3.12-slim-trixie                                                                                            | 3.13 / 3.14 slim                                                          | **Keep** 3.12 (security support to 2028-10); move with a sandbox stack refresh, not alone (Q3).                                                                            |
| Bifrost v2.6.0                                                                                                       | LiteLLM proxy (MIT core, enterprise parts), Envoy AI Gateway (Apache-2.0) | **Keep**: KOBE-1047 moves it to 2.9.1 (PR #1010); virtual keys, budgets and hierarchy are what Kaiju is built on.                                                          |
| llama.cpp `server-b12004`                                                                                            | text-embeddings-inference (Apache-2.0; CPU images large), Ollama (MIT)    | **Keep**: smallest CPU embedding server; bump the build with the next embeddings change (b13598 out; KOBE-1048 [E1]).                                                      |
| agent-sandbox v1.0.4, gVisor, Kata, k3s, Traefik, Helm, cert-manager, CNPG, Postgres 17, pgvector, Longhorn, Rancher | —                                                                         | **Keep**: these are the platform decisions (spec D-series, CLAUDE.md non-negotiables). Upgrades in U5; Helm 4 support is Q6.                                               |
| ClamAV 1.4 (optional, GPL-2.0 approved)                                                                              | —                                                                         | **Keep**: 1.4 is the LTS line; 1.5.5 is out, move when 1.4 support ends.                                                                                                   |
| tini                                                                                                                 | `dumb-init` (MIT)                                                         | **Keep** (2.2).                                                                                                                                                            |
| GitHub Actions (13, all SHA-pinned with a version comment)                                                           | —                                                                         | **Keep**: every pin is at its latest release; Trivy, Docker, Helm and kubectl setup actions are the official ones.                                                         |

## 5. Consolidation sweep

| Job                   | Libraries in Kaiju                                                   | Finding                                                                                         |
| --------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Validation            | `zod`; `@cfworker/json-schema` for third-party JSON Schemas          | Two jobs, not one: zod for Kaiju's own types, cfworker for schemas MCP servers send. No change. |
| Dates                 | none (built-in `Date`, `Intl`)                                       | Nothing to consolidate.                                                                         |
| UUIDs                 | none (`crypto.randomUUID`)                                           | Nothing to consolidate.                                                                         |
| Markdown / sanitizing | `react-markdown` + `remark-gfm` (web)                                | No sanitizer needed (no raw HTML); W1.                                                          |
| Diff                  | `diff` (server), `@codemirror/merge` (web editor)                    | Different jobs (patches vs side-by-side editor). No change.                                     |
| HTTP clients          | built-in `fetch`; `undici` (mcp-proxy address policy)                | One client; undici only where its `Agent` is needed.                                            |
| WebSockets            | `ws`                                                                 | One library.                                                                                    |
| Test DOM              | `happy-dom`, `jsdom`                                                 | C4.                                                                                             |
| Test utilities        | Testing Library, `axe-core`, Vitest, Playwright                      | One of each.                                                                                    |
| Icons                 | `lucide-react` + vendored LobeHub SVGs (data)                        | One package.                                                                                    |
| CSS utilities         | `clsx`, `tailwind-merge`, `class-variance-authority`                 | The shadcn trio; `tailwind-variants` could fold two of them but is not worth a PR.              |
| YAML / TOML           | `yaml`                                                               | One library; no TOML.                                                                           |
| Zip                   | `fflate`                                                             | One library, web and server.                                                                    |
| Logging               | `pino`                                                               | One library.                                                                                    |
| MCP SDK               | `@modelcontextprotocol/client` 2.3.1 and 2.5.0                       | C2.                                                                                             |
| WebAuthn              | `@simplewebauthn/server` 13.3.3 (through better-auth) and 14.0.3     | C3.                                                                                             |
| OpenTelemetry         | `@opentelemetry/core` 2.0.0, 2.12.0 (through assistant-ui) and 3.1.1 | Upstream (F6); nothing Kaiju can consolidate except by upgrading assistant-ui.                  |
| Node.js runtime       | Node 24 (services, web) and Node 22 (sandbox)                        | C1.                                                                                             |

## 6. Questions for Chris (ac-4)

One decision each; build tickets are filed only after the answers.

- **Q1. Next.js security upgrade (U1): file and run it now, ahead of the queue?** Recommended:
  yes, today; three of the eight advisories hit the proxy and App Router paths Kaiju serves.
- **Q2. Bundle the other advisory fixes (U2 pnpm, U3 es-toolkit/better-auth/hono) into one
  "advisory sweep" ticket, or one ticket each?** Recommended: one ticket, one PR; each change is
  small and they share the test run.
- **Q3. Move the sandbox image to Node 24 (C1) now, before Node 22's end of life on
  2027-04-30?** Recommended: yes, in the next sandbox image change; keep Python 3.12 until the
  next data-stack refresh.
- **Q4. Orbit 2.x: evaluate the Orbit 2.2.0 major (with inspect-ai 0.3.298) for the eval
  image, or stay on 1.0.3?** Recommended: open an evaluation ticket like KOBE-855 (Pi); stay on
  1.0.3 until it passes.
- **Q5. TypeScript 7: wait for typescript-eslint to support it, or plan a move to Biome/oxlint
  to get there sooner (W3)?** Recommended: wait; nothing in Kaiju needs TS 7 yet, and the typed
  lint rules and import guards matter more than compile speed.
- **Q6. Should the chart support and test Helm 4 (CI pins Helm v3.22.0; Helm 4.3.3 is
  current)?** Recommended: yes, add a Helm 4 lint/template job in CI and say "Helm 3.x or 4.x" in
  the guide once it passes; keep Helm 3 in CI as well until Helm 3 support ends.
- **Q7. Replace `busboy` with `@fastify/busboy` (R1)?** Recommended: yes, as an S ticket with the
  advisory sweep or on its own.
- **Q8. Align the duplicate pins (C2 MCP SDK, C3 simplewebauthn) and try one DOM test
  environment (C4)?** Recommended: yes for C2 and C3 (one small ticket); C4 only as a try with a
  stop rule (keep jsdom for axe if results change).

## 7. Re-running the inventory

```bash
node scripts/deps/inventory.mjs            # asks npm, PyPI, GitHub (gh) and OSV for what the cache lacks
node scripts/deps/inventory.mjs --offline  # cache only
node scripts/deps/inventory.mjs --refresh  # ignore the cache's age
node --test scripts/deps/parse.test.mjs    # parser tests (also in pnpm verify and CI `static`)
```

Only public package and repository names leave the machine. The cache is under
`$XDG_CACHE_HOME/kaiju-deps-inventory` (default `~/.cache`). Usage counts are import sites in
tracked source, so CLI tools (Prettier, Turbo), type packages and CSS-imported packages show 0
and are judged by their role instead.
