# KOBE-890: Move the sandbox from Pi 1.4.0 to Pi 1.6.1

- **Status:** in review (PR pending)
- **Branch / worktree:** `kobe-890-pi-161` in `../Kaiju-wt890`
- **Depends on:** KOBE-855 (evaluation, `docs/ledger/KOBE-855.md`); Chris chose 1.6.1 and approved
  leaving the 1.4.x pin on 2026-12-05.

## Plan

Port the KOBE-855 scratch branch (`df73fb950`, `32abb5fc0`, `691b1d9c9`: pins, server gate, e2e,
kaiju-exec grep/find on 1.6 semantics, bundle-level minimatch check) onto main, then move every
1.6.0 to 1.6.1 and re-check what changed between 1.6.0 and 1.6.1.

## Decisions

- **1.6.0 → 1.6.1 delta (npm tarballs diffed):** `dist/core/tools/{grep,find,ls,read}.js`,
  `dist/core/slash-commands.js` and `dist/modes/rpc/rpc-types.d.ts` are byte-identical (the RPC
  types are identical to 1.4.0's too). Built-in tool input schemas are unchanged since 1.4.0 except
  the grep/find/edit descriptions. The bash tool adds an optional `full_output_error` /
  `fullOutputError` when a truncated output could not be saved (output only). The
  `showCacheMissNotices` setting became `notices.*`; Kaiju's guarded `settings.json` is `{}`, so no
  effect. Codemode's `models.classify()` / `generateImages()` already existed in 1.4.0 (no new
  model-call path; Pi has no provider key in the sandbox). So the scratch kaiju-exec port applies
  unchanged ("verified Pi 1.6.0 and 1.6.1").
- **Pin sites:** `images/sandbox/pi/package.json` + lock (npm 12.2.2, same as the Dockerfile),
  `PI_PINNED_VERSION = "1.6.1"`, `PI_PREVIOUS_MINORS = ["1.4"]` (remove in a follow-up once no 1.4
  sandbox remains, as KOBE-518 did for 1.0), `VERIFIED_PI`, web `PI_VERSION`, e2e scripted hellos,
  `20-checks.sh` (`^1\.6\.`), `test-image.sh` (`pi is 1.6.x`), Dockerfile comment, workflow step
  name, `docs/licensing.md`, README, CLAUDE.md (pin note with the approval, architecture note).
- **Overrides:**
  - `cross-spawn` 7.1.2 **kept**: Pi 1.6.1 still pins 7.0.6 (CVE-2026-137199 CRITICAL).
  - `minimatch` **kept, raised to 11.0.10**: Pi 1.6.1 pins 11.0.3, which `npm audit` now flags
    (GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75 high; GHSA-3924-r96c-gp9w low on
    11.0.9). 11.0.10 has the same dependencies; Pi 1.8.0 pins 11.0.9. As KOBE-855 found, Pi's
    bundle inlines its own copy, so this fixes what audit/Trivy and Pi's unbundled entry see.
  - `undici` **dropped**: Pi 1.6.1 pins 8.12.4 itself (the version the scratch override forced);
    `npm audit --omit=dev`: 0 vulnerabilities. `test-image.sh` still asserts >= 8.12.2.
- **MCP argument coercion (KOBE-793/881) vs Pi 1.6:** Pi validates with pi-schema
  (`compile(schema, {coerce: true})`): numeric strings to numbers, a single value wrapped into an
  array, but an object sent as a JSON string is still refused ("expected object, got string"). So
  kaiju-policy's `message_end` JSON-string parse stays. It runs first (before validation), so a
  JSON-array string is parsed rather than wrapped by Pi. The `tool_call` event's `input` is the
  validated object that Pi then executes (`agent-loop.js` `prepareToolCall`, `args: validatedArgs`),
  so the server decides and the approval signs the final input. New real-Pi test pins this.
- **KOBE-882 spill probe in `test-image.sh`:** Pi 1.6 moved `limitMcpContent` from
  `pi-coding-agent/dist/extensions/mcp/tools.js` into `@earendil-works/pi-mcp` (now taking the
  saver as an argument). The probe now goes through `convertMcpResult` (Pi's real MCP result path).
  The spill itself is unchanged: `writeOutputFile("pi-mcp", ".txt")` into `tmpdir()`, mode 0600,
  and the `[Full output: <path> (read it with offset/limit)]` text kaiju-exec's `spill.ts` parses.
- **Not done (left for Chris, per KOBE-855 item 9):** `"cacheWarming": "off"` in the guarded
  settings and an explicit `compat.supportsDeveloperRole` in `kaijuModel()`; neither changes
  today's wire (no `promptCache`, completions models registered `reasoning: false`).

## Docs

No guide change. What an agent sees changes only in Pi's own tool descriptions for grep/find
(glob relative to the search path), which come from Pi and reach the model directly;
`docs/guide/for-agents/working-in-a-sandbox.md` names `find`/`grep` by purpose only, with no glob
semantics. Nothing a member or admin sees or can do changes.

## Open questions (for Chris or the coordinator)

- Dependabot PRs superseded by this PR (not closed here): #804 (Pi 1.4.0 → 1.7.0; 1.7 is out of
  scope) and #781 (ws 8.22.0 → 8.23.1 in `/images/sandbox/pi`; the new lock has ws 8.23.1).
  #711 and #638 are already closed. #782 (cross-spawn in the root `pnpm-lock.yaml`) is unrelated.
- ac-4 (gate1 conversation, approval card, compaction, resume after hibernation) needs the
  coordinator's deploy.

## Evidence (acceptance criteria → test or command output)

- **ac-1:** image built on the remote amd64 host; `test-image.sh` 93/93 ok (`pi is 1.6.x`,
  installed and bundled minimatch, cross-spawn, undici checks). Trivy runs in `sandbox-image.yml`
  on the PR. `third-party-licenses.json` regenerated from that image (`grok-mermaid` →
  `lovely-mermaid`, `pi-schema` added, `@stablelib/base64`/`fast-sha256` gone), then
  `pnpm licenses:update`; `pnpm license:check` passes (only the existing pending-gate warnings).
- **ac-2:** `services/server/src/sandbox-wire/pi-version.test.ts` (1.6.1 pinned, 1.6.x accepted,
  1.4.0 admitted with a warning naming the pin) and `sandbox-wire.connect.db.test.ts` "wakes a
  hibernated sandbox still on the previous Pi minor (1.4) and delivers" (14/14 against the dev
  Postgres).
- **ac-3:** `@kaiju/sandbox-agent` full vitest with real Pi 1.6.1: 168 files passed, 8 skipped;
  1492 tests passed, 69 skipped. Includes `kaiju-exec/tools.pi-parity.test.ts` (grep/find
  arguments and output vs Pi's own), `kaiju-policy.real-pi.test.ts` (codemode nested calls each
  checked; repeat ids blocked) and `kaiju-policy.json-args.real-pi.test.ts` (new: Pi's coercion
  checked and executed as one input). Also server `sandbox-wire/` 217 passed, web `lib/shell` 117,
  protocol 1426.
- **ac-5:** CLAUDE.md updated; docs evaluation above; Dependabot list above.
