# Dead code and unused libraries (KOBE-1049 part 2)

Run 2026-12-23 against `origin/main` at `8f80264dc`. Part 1 (code review) and part 3
(benchmarks) are separate sections of KOBE-1049 and run in their own lanes.

## Method

1. **knip 5.88.1** (ISC; `npx knip@5.88.1 --reporter json`, no config, not added as a
   dependency) over the whole pnpm workspace: unused files, exports, types and dependencies.
   knip 6.57 does not start on the GSD VM (its oxc native binary needs AVX: "Illegal
   instruction"). knip found 78 "unused" files, 1,740 exports, 1,936 types, 1 dependency and 4
   devDependencies.
2. **Cross-check of every candidate** with a word index over every tracked `.ts`, `.tsx`, `.js`,
   `.mjs`, `.cjs`, `.mts`, `.sh`, `.yaml`, `.yml` and `.json` file (tests, e2e and browser specs,
   scripts, the chart, workflows and images included): how often each flagged name occurs in its
   own file and in any other file. An export is **dead** only when its name occurs nowhere but its
   own declaration; then `git grep -w` over `docs/` (code samples, specs) and a look at the
   declaration (no string route, registry or dynamic import reaches it). Removed files were
   checked by path and import specifier the same way (the chart, Dockerfiles, `docs/install.md`,
   e2e scripts).
3. **Dependencies:** knip's dependency report, then a separate per-workspace check that every
   `dependencies`/`devDependencies` entry is named somewhere in the workspace (imports,
   configs, scripts); every hit was looked up (peer dependency, relative import, dynamic
   `require.resolve`).
4. **Python:** every lock (`images/sandbox/requirements.txt`, `images/skill-scan/requirements.txt`,
   `ci/orbit/requirements.txt`) parsed for its `# via` chains: each pinned package must lead to a
   top-level requirement. The sandbox data stack (`requirements.in`) is what members' agents use
   at runtime and was not judged by Kaiju's own imports.
5. **`tsc --noUnusedLocals --noUnusedParameters`** in a scratch run per workspace (the repo's
   ESLint `@typescript-eslint/no-unused-vars` already covers unused locals and imports).
6. **Feature flags, env knobs and migration-era shims:** every `KAIJU_*` name read by the
   services and web checked against the chart, docs, e2e, images and workflows; a grep for
   "legacy", "older agent", "deprecated", "remove once" and the like in product code.
7. Old-name fallbacks: `node scripts/rename/guard.mjs` passes, so every remaining old name is on
   `scripts/rename/allowlist.txt` (KOBE-754/838); Chris keeps those for now, none were touched.

## Removed

### Web (PR #1027)

| What                                                                                                                                                                                                                                                                                                                                                                                                                                              | Evidence                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| File `apps/web/lib/admin/api/team/audit.ts` (`listTeamAudit`, `TeamAuditEvent`, `TeamAuditPage`, `AUDIT_CATEGORY`)                                                                                                                                                                                                                                                                                                                                | Superseded by `lib/admin/api/audit-log.ts` (the KOBE-972 viewer, which serves both scopes); no importer anywhere.                  |
| `getBudgetStatus` (`lib/admin/api/budgets.ts`), `getRunUsage` (`usage.ts`), `getSkillReview` (`site/connector-skills.ts`), `publishTeamAgent` (`team/agent-builder.ts`), `downloadSkillBundle`, `uploadSkillZip` (`team/skills.ts`)                                                                                                                                                                                                               | API client helpers no component, page or test calls (the routes stay: the server, OpenAPI catalog and admin MCP still serve them). |
| `agentStatusLabel` (`admin/api/agents.ts`), `isRunEnded` (`chat/live.ts`), `foldLabel`, `LINEAGE_EXCERPT_MAX` (`chat/lineage.ts`), `sourceName`, `forkPointExcerpt` and its `EXCERPT_MAX` (`chat/fork.ts`), `NOTES_TAB_HREF` (`memory/tabs.ts`), `LAST_PANEL_REASON` (`shell/rail-panels.ts`), `columnOfRef` (`skills/quick-setup-staging.ts`), `EMPTY_VIEW` (`components/admin/audit/view-state.ts`), `CallToolParams` (`apps/bridge-schema.ts`) | Name occurs only in its own declaration across the repo.                                                                           |
| `resetWebConfigForTests` (`lib/config.ts`)                                                                                                                                                                                                                                                                                                                                                                                                        | "Tests only" helper no test calls.                                                                                                 |
| `EXPECTED_FAILURES` (`e2e/browser/tests/support/gate5.ts`)                                                                                                                                                                                                                                                                                                                                                                                        | No spec reads it (the shell gates keep their own `KAIJU_GATE_STRICT` handling).                                                    |

Web bundle (`next build`, first-load JS per route from `e2e/browser/perf/print-bundles.ts`):
**unchanged on all 95 routes** (`/` 3110 KB, 972 KB gzip before and after; `.next/static`
10,734,044 bytes before and after). The bundler had already dropped these unused exports.

### Server and packages (this PR)

| What                                                                                                                                                                                                                                                                                                       | Evidence                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Barrel files `services/server/src/event-stream/index.ts` and `services/server/src/policy/index.ts`                                                                                                                                                                                                         | Every importer names the module file directly (`append.js`, `engine.js`, ...); no import of the folder or `index.js`.                                                                                      |
| `isActiveMessageRun` (`sandbox-wire/run-state.ts`)                                                                                                                                                                                                                                                         | Its only caller was the built-in web search frame handler removed by KOBE-606 (`d6f5bad55`).                                                                                                               |
| `repoReadOnly` (`git/mirror/store.ts`)                                                                                                                                                                                                                                                                     | The commit flow reads `host_state` itself (`git/repo-commit/store.ts`); `readOnlyReason` stays.                                                                                                            |
| `holdForTurn` (`skills/drafts/queued-edits.ts`)                                                                                                                                                                                                                                                            | Superseded by `markAgentSave` (`agent-tools/edit.ts`), which sets `agent_run_id`.                                                                                                                          |
| `setPersonalSkillsDisabled`, `setCatalogSwitches`, `setEvalJudgeAlias` (`skills/settings.ts`)                                                                                                                                                                                                              | One-line `withTeam` wrappers; the console writes all of them in one transaction through `setTeamSkillSettings`, which calls the private `write*` functions.                                                |
| `listWorkspaceConnectorSkills` (`connectors/skill-sync/workspace.ts`)                                                                                                                                                                                                                                      | Wrapper never called; `workspaceConnectorSkills` stays.                                                                                                                                                    |
| `teamIdleSetting` (`sandbox-lifecycle/store.ts`)                                                                                                                                                                                                                                                           | The lifecycle reads `teams.settings[TEAM_IDLE_MINUTES]` with the team row (`lifecycle.ts:581`).                                                                                                            |
| `preconditionFailed`, `agentDefinitionOf` (`agents/http.ts`), `galleryCreateMetaSchema` (`agents/schemas.ts`)                                                                                                                                                                                              | Name occurs only in its own declaration.                                                                                                                                                                   |
| `isGitToolName`, `GIT_WRITE_TOOL_NAMES` and then `GIT_TOOL_NAMES` (`git-tools/catalog.ts`; a second knip pass), `GIT_MIRROR_MAX_INFLATED_BYTES`, `GIT_MIRROR_MAX_DISK_BYTES` (`git/mirror/limits.ts`; `GIT_MIRROR_LIMITS` stays), `runningConversions`, `runningRefreshes` ("tests" getters no test reads) | As above.                                                                                                                                                                                                  |
| `ADD_MEMBERS_MAX` (`teams/add-existing.ts`), `CONNECTOR_PROMPT_ARG_NAME_MAX` (`packages/db/src/connectors/prompts.ts`), `PATCH_SCHEMA` (`sso/scim/schemas.ts`), `CHANGE_DEBOUNCE_MS` (`workspace-files/change-stream.ts`)                                                                                  | Unused duplicates: the limits are enforced elsewhere (`teams/schemas.ts` `.max(50)`, `CONNECTOR_PROMPT_ARG_NAME_PATTERN` `{1,64}`, the SCIM PATCH parser in `sso/scim/user-input.ts`, `HINT_DEBOUNCE_MS`). |
| Types `GitConnectionUpdateBody`, `SwitchPair`, `HeaderSource`, `ListThreadsQuery`, `UnitStep`, `SiteMemoryWire`, `RecordedRun`, `ChecklistId`, `SiteRuleBody`, `TeamRuleBody`                                                                                                                              | `z.infer` aliases and the like that nothing names.                                                                                                                                                         |
| `FAKE_EMBEDDING_DIMS` (`testing/fake-embeddings.ts`), `tokenFor` (`testing/project-commits-fixture.ts`)                                                                                                                                                                                                    | Test fixtures no test uses.                                                                                                                                                                                |
| Unused parameter `deps` of the private `gate()` in `memory/agent.ts`                                                                                                                                                                                                                                       | `tsc --noUnusedParameters`.                                                                                                                                                                                |

### Counts

- Files: 3 (1 web, 2 server barrels).
- Exports: 19 in web and e2e (plus the 4 of the removed file), 34 in server and `@kaiju/db`;
  1 unused parameter.
- npm dependencies: 0. Python requirements: 0.
- Image sizes: no dependency, Dockerfile or Python change, so the images differ only by the
  removed JS (a few KB); not rebuilt.

## Kept, and why

- **Every npm dependency.** knip's only dependency hit, `@cfworker/json-schema` (server), is
  loaded with `createRequire(...).resolve()` into the app validation worker
  (`apps/validate-pool.ts`). `@modelcontextprotocol/client` and `/core` (web, dev) are peer
  dependencies of `@modelcontextprotocol/ext-apps` (the bridge interop test); `@testing-library/dom`
  is a peer of `@testing-library/react`. `charts/kaiju`'s devDependencies on four services
  declare its tests' relative imports of their sources (turbo and the affected plan follow them).
  `@earendil-works/pi-ai` (sandbox-agent, "unlisted") comes from Pi in the sandbox image.
- **Every Python requirement.** All three locks resolve to their top-level pins with no orphan;
  `win-unicode-console` (skill-scan) is pinned with a `sys_platform == 'win32'` marker and never
  installed. The sandbox data stack is the members' runtime.
- **knip's other "unused" files:** entry points knip cannot see: the server CLIs (`dist/cli/*.js`,
  run by the chart's preflight Job, the gate scripts and `docs/install.md`), Pi extensions loaded
  by path from `images/sandbox/Dockerfile` (`kaiju-exec`, `kaiju-tools`, `kaiju-policy`),
  test-only Pi extensions, eval configs, e2e and gate clients, `tools/bifrost-capture`, the
  `elkjs-stub` files and the licence inventory CLI used by the image workflows.
- **`services/sandbox-agent/src/kaiju-policy/protocol.ts` `ReadyMessage`, `RefusedMessage`,
  `CheckMessage`:** unused types, kept as the written contract of the policy channel (a security
  boundary).
- **Exports used only inside their own file (about 2,600) and exports whose name also occurs
  elsewhere (about 1,000):** not dead code. Dropping the `export` keyword from thousands of
  declarations would touch most files while other lanes work in them, for no runtime gain (the
  bundler and `tsc` already ignore them). See the uncertain list.

## Uncertain: for Chris (one decision each)

1. **knip in CI?** Add knip (ISC) as a root devDependency with a config naming the entry points
   above, and fail CI on new unused files, dependencies and dead exports only (not on
   "export used only in its file"). Recommendation: yes, after this cleanup, files and
   dependencies first. knip 5.x is needed on the GSD VM (knip 6 needs AVX).
2. **Old sandbox-agent compatibility shims.** `packages/protocol/src/sandbox-wire/legacy-web-search-frames.ts`
   and its server handler keep pre-KOBE-606 (2026-11-10) sandbox images connected during an
   upgrade; the run-token "legacy path" in `sandbox-wire/delivery/claim.ts` serves agents from
   before KOBE-118; several "older agent" fallbacks in `packages/protocol` and the sandbox agent
   cover older images. Removing them needs a rule for the oldest sandbox image a server must
   still talk to (for example: the previous release only). Recommendation: set that rule, then
   remove the shims older than it in one PR.
3. **Thread lineage spec drift.** `forkPointExcerpt` and `LINEAGE_EXCERPT_MAX` (TL3, the fork
   point excerpt in the lineage strip, `docs/specs/thread-lineage-and-folders.md`) were dead: the
   strip no longer shows an excerpt. Either the spec is out of date or the excerpt was lost;
   removed here as dead code either way.
4. **Unused parameters left in place:** `storeBlob(db, sync, ...)` in
   `services/server/src/workspace-files/upload.ts` (three callers pass a `sync` it never reads),
   `rev` threaded through `startPreview`/`runPreview` in `skills/drafts/scan-preview.ts` (the scan
   reads the revision again on purpose), and `gw` in a real-Pi test helper. Small API changes;
   left for whoever next works there.
5. **Tuning env vars without chart values or docs** (for KOBE-1051): for example
   `KAIJU_EGRESS_*_TIMEOUT_MS`, `KAIJU_EGRESS_CACHE_TTL_MS`, `KAIJU_MODEL_GATEWAY_RESERVATION_TTL_MS`,
   `KAIJU_CLAMAV_TIMEOUT_MS`, `KAIJU_MODELS_SYNC_INTERVAL_MS`, `KAIJU_MAX_KERNELS`,
   `KAIJU_KERNEL_IDLE_MS`, `KAIJU_RESTORE_MAX_BYTES`. They are validated with defaults, not dead;
   either document them as operator knobs or fold them into constants.
6. The env scan found no dead feature flag (no `KAIJU_*` switch that nothing sets and nothing
   documents and that only turns a code path off); item 5 lists the tuning knobs it did find.
