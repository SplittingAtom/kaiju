# KOBE-855: Evaluate Pi 1.6 in the sandbox (RPC mode) before changing the 1.4.x pin

- **Status:** merged (PR #779); earlier: in review (branch committed, not pushed). Pi stays at 1.4.0 on this branch.
- **Branch / worktree:** `group-181-kobe-855-pi16-eval` in `../Kobe-g181`. The 1.6.0 trial is the
  local-only branch `k855-pi16-scratch`, three commits on top of this branch:
  - `df73fb950`: Pi 1.6.0, undici override 8.12.4.
  - `32abb5fc0`: every pin site, the server's Pi gate, e2e, and kaiju-exec grep/find on 1.6
    semantics.
  - `691b1d9c9`: image licences and a bundle-level minimatch check.

  It is the adoption candidate the e2e run tests. It must not merge before Chris approves.

- **Depends on:** Chris's approval for any pin change (ac-3). Dependabot #711 (Pi 1.6.0) and #638
  (Pi 1.5.2 + minimatch) stay open and untouched.

## Summary

- Pi 1.6.0 works in RPC mode behind kaiju-sandbox-agent with no wire, model, policy, compaction or
  session change needed. With only the pin bumped, the only real-Pi test failures were the version
  pin checks and the kaiju-exec grep/find parity tests (Pi changed its rg and fd semantics).
- Adopting 1.6 also needs:
  - the server's Pi version gate (`PI_PINNED_VERSION`), without which the server refuses every 1.6
    sandbox;
  - the e2e pin check;
  - kaiju-exec grep/find rewritten to Pi 1.6's semantics.

  All three are done on the scratch branch. There, the sandbox-agent, web, protocol and server
  version tests pass, and the 1.6 image passes `test-image.sh` 91/91.

- #638's minimatch bump is a security fix (GHSA-g3hv-75wg-m249, moderate). This branch applies it
  within Pi 1.4.0 as an npm override. But Pi's running code carries its own inlined copy of
  minimatch, and of undici too (see Risks), so only a Pi upgrade fixes what actually runs.
- **Recommendation:** adopt 1.6 soon, from the scratch branch's changes, once the e2e shards below
  pass on it. Do not merge Dependabot #711 as it is. Details at the end.

## ac-1: changes between 1.4.0 and 1.6.0 that matter to RPC mode

Sources: `CHANGELOG.md` and `docs/` of the 1.4.0 and 1.6.0 npm tarballs (diffed), plus the
Dependabot notes on #711 and #638. Releases: 1.5.0 (2026-11-02), 1.5.1 (11-09), 1.5.2 (11-10),
1.6.0 (11-20). 1.6.1 and 1.7.0 also exist now.

How Kaiju uses Pi: `pi --mode rpc --session <file>` plus the lockdown flags (`pi/pi-launch.ts`),
an empty guarded `settings.json` and `models.json`, the kaiju-models provider (gateway base URL,
no `promptCache`), kaiju-exec replacing the built-in tools (grep and find reimplemented over the
executor), kaiju-policy as the last `-e`.

### Wire protocol and RPC process lifecycle

- **Shutdown (1.5.1, docs/rpc.md):** closing stdin now waits for pending work before exit. SIGTERM
  and SIGHUP start an orderly shutdown. Once a shutdown has started, stdin EOF or a single signal no
  longer cuts it short; a second signal exits at once. `ctx.shutdown()` while idle now exits right
  away (before, it waited for the next command). Effect: Pi may take longer to exit on terminate
  and hibernate. The agent's terminate and reclaim tests passed. The e2e hibernate step is the one
  to watch.
- **`new_session` / `switch_session` / `fork` / `clone` (1.6.0):** extension `session_start` and
  `resources_discover` handlers now run once, not twice. RPC clients now also get events emitted
  by `session_start` handlers (for example `entry_appended`). The agent's wire parser tolerated
  this in tests (no failures).
- **Diagnostics (1.6.0):** problems found when the session is replaced, and
  `Could not restore model ...`, now go to stderr in RPC mode, once each. `enabledModels` warnings
  are no longer repeated per `new_session`. Only stderr content changes.
- **Extension handler errors (1.6.0):** an exception in a `pi.events` handler is now reported as
  `extension_error` in RPC mode instead of `console.error`.
- **`get_last_assistant_text` (1.6.0):** now skips aborted or failed turns and tool-call-only
  messages. Kaiju does not send this command (not in its allow-list), so no effect.
- **Reload during a run (1.5.1):** SDK and RPC reloads now ask the caller to wait while a response
  or compaction runs. Kaiju does not reload.

### Abort, interrupt and tool calls

- **Esc/abort during a batch of tool calls (1.6.0):** calls that had not started now get an
  "Operation aborted" result entry in the session. Before, they were left without a result. Session
  files after an aborted run now hold extra `toolResult` entries. The stop tests
  (`stop-before-answer`, `agent.stop-before-prompt`, `agent.terminate`) passed.
- **Uncaught `AbortError` exits fixed (1.6.0):** `read` cancelled while opening, and the session
  picker. This fixes a crash path.
- **Tool argument validation moved to `@earendil-works/pi-schema` (1.5.0, breaking):** plain JSON
  Schema tools (MCP tools, kaiju-tools) now get TypeBox-style coercion (numeric strings to
  numbers, a single value wrapped into an array). Validation messages the model sees change
  wording. kaiju-policy sees the arguments after coercion and approvals sign that canonical input,
  so approval HMACs stay consistent. The policy and approval tests passed.
- **Extension imports (1.5.0):** `Type`, `Static` and `TSchema` from `@earendil-works/pi-ai` now map
  to a compat entry. The kaiju-models, kaiju-tools and kaiju-exec extensions loaded and passed.
- **`pi.exec` (1.5.0, 1.6.0):** new `maxBuffer` / `truncated`. SIGKILL 5 s after SIGTERM is ignored.
  Signal exits now report 128+n instead of 0. Kaiju's tools go through kaiju-exec, so this applies
  only to extensions using `pi.exec`.
- **Built-in tools:** `read` streams files (1.5.1), with optional `ReadOperations.createReadStream`.
  kaiju-exec's `readOperations` has no `createReadStream` and falls back to `readFile`, which
  passed. The bash tool keeps the end of a single >100 KB last line (1.6.0). Edit keeps line
  endings (1.5.1).
- **grep and find (1.5.1, 1.6.0): kaiju-exec must change with the bump.**
  - kaiju-exec reimplements both tools (`kaiju-exec/search.ts`, `executeGrep` / `executeFind`)
    over the executor. It reuses Pi's tool descriptions and schemas, so the model is told Pi 1.6
    semantics while the 1.4 code still runs. Diff of Pi's `dist/core/tools/{grep,find}.js`, 1.4.0
    to 1.6.0:
  - **grep:**
    - A directory search runs rg inside the search path on `.`, so `glob` is relative to `path`
      (Pi #11807).
    - A leading `./` in `glob` is dropped; `!` still negates.
    - Context lines come from `rg --context` (`context` events) instead of reading every matched
      file. The 1.4 code read whole files over the executor (Pi #9276).
    - `context` and `limit` are floored.
    - Paths may arrive base64-encoded (`bytes`).
    - "N matches limit reached" needs proof of one more match, and the last match keeps its
      trailing context.
    - A lone CR inside a line is kept.
  - **find:**
    - A leading `./` is dropped.
    - A relative path pattern is anchored at the search path: Pi prefixes the glob-escaped path
      instead of `**/`, so `src/*.ts` no longer finds `pkg/src/*.ts` (Pi #12066).
    - `--ignore-case` is set explicitly for an all-lowercase anchored pattern.
    - `limit` is floored and at least 1. Before, `limit: 0` gave fd `--max-results 0`, which is
      unlimited.
    - fd is asked for `limit + 1` results, and the notice appears only when more than `limit`
      came back.
  - With only the pin bumped, `tools.pi-parity.test.ts` caught the argument differences; output
    happened to match for the cases it had. The scratch branch (`32abb5fc0`) ports all of the
    above. It extends the fake rg and fd (context events, relative globs, fd globs,
    `--max-results`; the log now records the resolved search target). It also adds parity cases
    and asserts the 1.6 results directly:
    - `./`-prefixed and negated globs;
    - `limit: 0` and fractional limits;
    - an exact limit;
    - anchored `src/*.ts` vs nested `pkg/src`;
    - smart case;
    - `context` with a limit.
- **OpenAI-compatible requests (1.5.1, breaking):** `"tools": []` is no longer sent when every tool
  is disabled; the field is omitted. If Bifrost or a provider behind it needs it, set
  `compat.requiresToolsWithToolHistory`.

### Model and provider config

- **System role (1.6.0) (corrected after review):** the default did change for the gateway.
  - In pi-ai 1.4.0, `openai-completions` auto-detects `supportsDeveloperRole` as
    `!isNonStandard && !isOpenRouter`, which is true for the kaiju provider (gateway URL, no
    `compat`). In 1.6.0 it is true only for api.openai.com (`isOpenAI`). So for a _reasoning_
    model on `openai-completions`, 1.4 sends the system prompt and mid-conversation system
    messages as `developer`, and 1.6 sends `system`.
  - **For Kaiju today there is no wire change.** The role is chosen as
    `model.reasoning && compat.supportsDeveloperRole ? "developer" : "system"`. `kaijuModel()`
    (`kaiju-models/provider.ts`) registers every `openai-completions` model with
    `reasoning: false`, because OpenAI-compatible endpoints reject unknown reasoning parameters.
    So Kaiju's chat-completions models get `system` in both versions. The Responses, Anthropic and
    Google APIs do not use this setting.
  - The change would matter if `kaijuModel()` ever marked completions models as reasoning, for
    example for an o-series or DeepSeek-R model through Bifrost. Then 1.6 would send `system`
    where 1.4 sent `developer`; OpenAI's reasoning models accept both, while some
    OpenAI-compatible servers reject `developer`. To keep this independent of Pi's defaults, the
    adoption PR can set `compat.supportsDeveloperRole` explicitly in `kaijuModel()` (decision for
    Chris).
  - `42-model-gateway-run.sh` covers one run per API kind. It does not include a reasoning
    completions model, because Kaiju registers none.
- **Output token limit (1.5.1):** the default output limit leaves 15% of the estimated input
  unused, and near a full window at most 32,768 output tokens are requested. Kaiju sets
  `maxTokens` from the catalog (KOBE-259), and Pi still clamps it, so close to the window
  `max_tokens` can come out lower than in 1.4.
- **Retries (1.5.1, 1.6.0):** more provider errors now trigger Pi's automatic retry: "Connection
  closed.", `ECONNRESET` / `EPIPE` / `ETIMEDOUT`, and streams cut short after the reply began.
  Retries run inside Kaiju's run, so a run may send more gateway requests than before. They are
  still within the budget reservation, but a run whose stream breaks mid-reply is now retried by
  Pi rather than failing.
- **`cacheWarming` default `"streaming"` → `"idle"` (1.5.1):** idle warming keeps caches warm for up
  to 30 minutes _between runs_, which means extra model requests. It applies only to models with a
  `promptCache` lifetime. The kaiju provider's model entries (`kaiju-models/provider.ts`
  `kaijuModel()`) have none, so nothing is warmed today. To keep it that way, put
  `{"cacheWarming": "off"}` in the guarded `settings.json` (below).
- **Anthropic message threads (1.5.1, widened in 1.6.0):** on by default only when the baseUrl is
  api.anthropic.com. The kaiju provider's baseUrl is the model gateway, so this stays off unless
  `compat.supportsMessageThreads` is set.
- **New `compat` keys (1.5.1):** `promptCacheKeyMode`, `requiresNonNullAssistantContent`,
  `requiresToolsWithToolHistory`, `supportsStrictMode`. New built-in default models and catalog
  (models.dev v2). None of this matters because Kaiju passes `--model kaiju/<model>` and an empty
  `models.json`.
- **Strict tools (1.5.1, 1.6.0):** Anthropic non-strict schemas keep root `$defs` (fixes MCP tools
  with `$ref`). OpenAI tools with an untyped schema node are sent non-strict instead of failing
  with a 400. Mistral is non-strict by default. These are fixes for MCP-heavy runs.
- **Compaction and branch summaries (1.5.0):** summaries honor context edits and the thinking
  level, and stop passing an OAuth token as an API key. Kaiju uses no OAuth. The
  `kaiju-models.compact` and `branch-summary` real-Pi tests passed.
- **Undici:** Pi 1.6.0 depends on undici 8.12.4, fixing six GHSAs (GHSA-mqg3-3v4r-cm32,
  GHSA-7xg3-fphp-28hg, GHSA-5rm8-gv32-r954, GHSA-9v6h-8rgp-m69f, GHSA-3g9m-rv3r-w5w2,
  GHSA-r4pc-4jcp-7pqc). 1.5.0 already moved it to 8.12.3.

### Session files

- `docs/session-format.md` and `docs/compaction.md` are byte-identical between 1.4.0 and 1.6.0.
- A failed session write no longer leaves entries in memory that are missing on disk (1.5.0).
- Resuming after `/tree` restores the right thinking level (1.5.1).
- 1.5.2's "session folder is gone: Continue / Fork / Cancel" prompt is interactive mode and
  `ctx.switchSession()` only. RPC `--session <file>` is not affected. The session-continuity tests
  passed.

### CLI flags and Node

- No flag Kaiju passes changed or was removed: `--mode rpc`, `--session`, `--no-extensions`,
  `--no-approve`, `--no-context-files`, `--no-skills`, `--no-prompt-templates`, `--no-themes`, `-e`,
  `--skill`, `--thinking`, `--model`, `--append-system-prompt`.
- New commands only: `pi auth login|logout` and `PI_SELF_UPDATE_COMMAND` (`pi mcp add|remove`
  already existed in 1.4.0). None is reachable from RPC mode.
- Node engine unchanged: `>=22.19.0`. The image's Node 22 passes.
- **Breaking for TUI extensions only (1.6.0):** `render()` returns `readonly string[]`. Kaiju's
  extensions render nothing.

## ac-2: tests

| What                                                                  | Pi 1.4.0 (this branch)                 | Pi 1.6.0, pin only (`df73fb950`)                           | Pi 1.6.0, adoption candidate (scratch head)                      |
| --------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| `@kaiju/sandbox-agent` vitest (all)                                   | 1464 passed, 58 skipped                | 1460 passed, **4 failed**, 58 skipped                      | 1464 passed, 58 skipped (parity file grows from 8 to 18 tests)   |
| of which real-Pi (`real-pi` + `pi-parity`)                            | all passed                             | 137 passed, 4 failed, 7 skipped (root-only identity cases) | all passed, the same 7 skipped                                   |
| `images/sandbox/test-image.sh` (image built on the remote amd64 host) | 90/90 ok (with the ac-4 minimatch fix) | 88 ok, 1 FAIL (`pi is 1.4.x`)                              | 91/91 ok (`pi is 1.6.x`, installed and bundled minimatch checks) |
| `@kaiju/web` vitest                                                   | not run (unchanged)                    | not run                                                    | 4589 passed                                                      |
| `@kaiju/protocol` vitest                                              | not run (unchanged)                    | not run                                                    | 1411 passed                                                      |
| server `pi-version` + `tool-frame-gate` tests                         | not run (unchanged)                    | not run                                                    | 106 passed, 6 skipped (DB)                                       |
| `pnpm license:check`                                                  | pass                                   | not run                                                    | pass (grok-mermaid replaced by lovely-mermaid, Apache-2.0)       |

Not run locally: the server's DB suites (`test:db`) and the other server unit tests. Their fake
sandboxes greet with `PI_PINNED_VERSION`, so they follow the bump. CI runs them on the pushed
branch.

The four failures with only the pin bumped:

1. `pi-extension-api.real-pi.test.ts` › "is the version installed": the pin guard (`VERIFIED_PI`).
2. `pi-extension-api.real-pi.test.ts` › "is the version this surface was verified against": the
   same guard. The extension API surface checks in that file passed.
3. `kaiju-exec/tools.pi-parity.test.ts` › grep: Pi now runs `rg … -- needle .` (cwd = path);
   kaiju-exec still passes the absolute path.
4. `kaiju-exec/tools.pi-parity.test.ts` › find: Pi now runs `fd --glob … --max-results 1001`;
   kaiju-exec passes `--glob` later and `--max-results 1000`.

All other real-Pi suites passed on 1.6.0:

- wire, runs, stream, and the stop-before-prompt and stop-before-answer tests
- terminate and reclaim
- compaction, branch summary, model change, redirect, and the system prompt
- thinking, session continuity, context viewer, egress, and the policy extension
- the kaiju-tools suites (artifacts, project and commit, memory, editor, file edit, share, skill
  draft, sync conflicts) and app cards
- the kaiju-exec RPC bash test and the memory cache prefix test

**The k3d e2e suite was not run here.** It needs CI. To run it, push the scratch branch and
dispatch the e2e workflow on it.

```bash
git push -u origin k855-pi16-scratch
gh workflow run e2e.yml --ref k855-pi16-scratch -f shards='["suite","cold-start","executor","gate1"]'
```

(Corrected after review.) My first version of this ledger said the dispatched run would only hit
known unit-test failures. That was wrong: two things would have stopped every shard on the
pin-only commit.

- `e2e/run/20-checks.sh` (sourced by every shard) waits for `^1\.4\.` in the sandbox log and
  asserts "sandbox has Pi 1.4.x".
- More fundamentally, the server refuses a hello whose Pi minor is neither `PI_PINNED_VERSION`'s nor
  in `PI_PREVIOUS_MINORS` (`packages/protocol/src/sandbox-wire/pi-rpc.ts`,
  `services/server/src/sandbox-wire/pi-version.ts`), closing with `unsupported_version`. A 1.6
  sandbox would never connect.

The scratch head fixes both: it sets `PI_PINNED_VERSION = "1.6.0"`, sets
`PI_PREVIOUS_MINORS = ["1.4"]` (sandboxes from the old image keep connecting, with a warning, until
recreated), and makes the 20-checks pattern `^1\.6\.`. The e2e workflow builds the images itself.
The steps that drive real Pi over RPC:

- `e2e/run/32-hibernate-wake.sh`: Pi ready after wake, and the new shutdown semantics on hibernate.
- `e2e/run/42-model-gateway-run.sh`: Pi model wiring (KOBE-41), one run per API kind through the
  gateway. This is the check for the `system` role and tools omission.
- `e2e/run/43-compaction-and-stop.sh`: compaction (KOBE-213) and stop mid-run.
- `e2e/run/44-artifacts.sh`, `45-projects-fork.sh`, `46-titles-follow-ups.sh`: kaiju-tools calls,
  fork, and follow-ups.
- `e2e/run/36-approvals.sh`: approval wait through kaiju-policy.
- Shard `cold-start`: hibernated to first answer.
- Shard `executor`: the whole suite with the paired tool uid, which covers the kaiju-exec routed
  tools.
- Shard `gate1`: refresh mid-run and killing a sandbox mid-run.

`31-sandbox-wire.sh`, `34-runs.sh` and `35-interrupted-runs.sh` use a scripted agent, not real Pi.
They do not test the Pi change.

**Result (2026-11-30, coordinator):** dispatched on the scratch head 691b1d9c9, run 46436807156.
All four shards passed with Pi 1.6.0: `suite`, `cold-start`, `executor` and `gate1`, and every
image built. The `stories` job failed only because a dispatched subset leaves it no gate logs to map
to U1-U16 (it reports "no gate-log-* artifacts"), and `k3d` is the summary of those jobs; neither
says anything about Pi.

Test images `kaiju-sandbox:k855-pi16`, `kaiju-sandbox:k855-mm` and `kaiju-sandbox:k855-adopt` were
removed from the build host.

## ac-4: minimatch (#638)

- **It is a security fix:** GHSA-g3hv-75wg-m249, "minimatch has potential denial of service via
  globparts amplification", moderate. Affects `>=7.0.0 <11.0.1`; fixed in 11.0.1. `npm audit` on the
  Pi 1.4.0 lockfile reported it (minimatch 10.2.6). Pi 1.5.0's "Updated glob matching to prevent
  denial of service from amplified glob patterns" is the same fix.
- **Applied within Pi 1.4.0** as an npm override in `images/sandbox/pi/package.json`
  (`"minimatch": "11.0.3"`, the version Pi 1.5.0–1.7.0 pin). Lockfile refreshed. It adds
  `@isaacs/nonrecursive-glob-match` 1.1.0 (BlueOak-1.0.0, already allowed) and a top-level
  brace-expansion 5.1.2 (MIT). `npm audit --omit=dev`: 0 vulnerabilities.
- **Compatibility:** Pi 1.4.0's unbundled code calls only `minimatch(path, pattern, {nocase})`
  (`dist/core/model-resolver.js`, `package-manager.js`), which minimatch 11 keeps. The package
  entry loads with it.
- **New `test-image.sh` check:** "pi's minimatch is >= 11.0.1", next to the existing undici check.
  It guards the installed package, not the bundled copy that runs; the comment says so. The
  scratch branch relabels it "installed minimatch" and adds "pi's bundle runs minimatch 11". That
  check looks for minimatch-11 code (`slashOrSurrogate`) in `dist/bundle/chunks`: present in the
  1.6.0 bundle, absent in 1.4.0's, so it can only pass after the upgrade.
- **Results:**
  - sandbox-agent vitest: 1464 passed, 58 skipped, the same as the baseline.
  - Image rebuilt; `test-image.sh`: 90/90 ok, including the new minimatch check.
  - `images/sandbox/third-party-licenses.json` regenerated (collect-licenses.sh + `image-report`).
  - `pnpm licenses:update` run. `pnpm license:check` passes (only the existing multidict
    pending-gate warnings).
- **Limit of this fix:** Pi's `pi` binary is `dist/bundle/cli.js`, and the bundle inlines its own
  minimatch 10.2.6. The extensions get the bundle's modules through Pi's virtual-module loader.
  So the override fixes what `npm audit` and Trivy see, and Pi's unbundled entry. It does not fix
  the code that runs.
  - Exposure is low: the runtime copy only sees patterns Kaiju controls. `--models` / `enabledModels`
    are never set (`settings.json` is `{}`) and packages are off (`--no-extensions`). The model's
    grep and find globs go to rg and fd, not minimatch.
- **Separate finding (needs a ticket):** the npm CLI the image copies from the Node base
  (`/usr/local/lib/node_modules/npm`) ships minimatch 10.2.5. That is in the same advisory range,
  is outside Pi, and is not changed here. The coordinator should file it; it is not in Hadron yet.

## Risks

- **The undici override (KOBE-519) has the same limit.** Pi's bundle inlines undici (module
  wrappers named `node_modules/undici/lib/...` in `dist/bundle/chunks`). The running Pi 1.4.0 uses
  the undici it was built with (its package.json says 8.10.2), not the overridden 8.12.2 in
  `node_modules`. The undici GHSAs fixed since then reach the running code only with a Pi upgrade
  (1.6.0 bundles 8.12.4). Pi's HTTP peer is Kaiju's own model gateway, which limits exposure. This
  is the main security argument for upgrading.
- **grep and find semantics:** kaiju-exec must ship together with the Pi bump. Pi 1.6 with the
  old kaiju-exec would describe 1.6 semantics to the model while running 1.4 ones. In particular,
  `limit: 0` would be unlimited, and `context` would read whole files. The scratch branch ships
  them together.
- **Rollout:** `PI_PREVIOUS_MINORS = ["1.4"]` must stay until every sandbox runs the 1.6 image.
  Team SandboxTemplates move via the server's team reconcile. Then remove it, as KOBE-518 did
  for 1.0.
- **Shutdown timing:** a slower orderly exit on stdin close could push against the terminate and
  hibernate grace periods. The unit tests passed; e2e 32 and gate1 are the real check.
- **More automatic retries** can mean more gateway requests per run (cost and budget accounting).
- **Validation and coercion changes** alter error text the model sees and coerce MCP arguments. The
  approval signature is over the post-coercion input, which stays consistent.
- **Upstream pace:** 1.6.1 and 1.7.0 are already out. If approved, bump to the newest 1.6.x that
  passes the same checks, or evaluate 1.7 separately.

## Recommendation for Chris

**Adopt Pi 1.6 now, as its own ticket.** Conditions:

- the scratch branch passes the e2e shards above (done 2026-11-30, run 46436807156);
- the kaiju-exec grep/find parity change lands in the same PR.

Reasons:

- The RPC surface Kaiju relies on is unchanged: flags, wire, session format, Node engine and
  extension API.
- The behavior changes are fixes Kaiju benefits from: abort results, shutdown, and strict-schema
  and MCP `$ref` fixes.
- The minimatch and undici fixes only reach the running code through a Pi upgrade.

Do not merge Dependabot #711 as is: it predates the rename (`kobe-sandbox-pi`) and keeps undici at
8.12.2. Close #711 and #638 once the adoption PR lands.

If you approve, the adoption PR is the scratch branch's three commits (`df73fb950`, `32abb5fc0`,
`691b1d9c9`, rebased on main) plus the CLAUDE.md change and the two optional settings. In full:

1. **Pin:**
   - `images/sandbox/pi/package.json`: `"@earendil-works/pi-coding-agent": "1.6.0"` (or the newest
     1.6.x verified the same way), overrides `{"undici": "8.12.4"}`. The minimatch override goes:
     1.6.0 pins 11.0.3.
   - `package-lock.json` refreshed (`df73fb950`).
2. **Server gate** (`32abb5fc0`):
   - `packages/protocol/src/sandbox-wire/pi-rpc.ts`: `PI_PINNED_VERSION = "1.6.0"`,
     `PI_PREVIOUS_MINORS = ["1.4"]` during the rollout.
   - `frames/session.ts`: comment.
   - `services/server/src/sandbox-wire/pi-version.test.ts`: 1.6 pinned, 1.4 accepted with a
     warning.
   - A follow-up empties `PI_PREVIOUS_MINORS` once no 1.4 sandbox remains.
3. **CLAUDE.md** (not on the scratch branch; only with Chris's approval):
   - Non-negotiables: "Pi `1.4.x` in RPC mode behind `kaiju-sandbox-agent` …" becomes "Pi `1.6.x` …".
   - Architecture: "Pi pinned 1.4.0" becomes "Pi pinned 1.6.0".
   - Record the approval as the file does for other exceptions (who, date, KOBE-855).
4. **Image** (`32abb5fc0`, `691b1d9c9`):
   - `images/sandbox/Dockerfile` comment becomes "Pi 1.6.x". Node 22 and the bundle path are
     unchanged.
   - `test-image.sh`: "pi is 1.6.x", the installed-minimatch check relabelled, and the new
     bundle-level minimatch check.
   - `.github/workflows/sandbox-image.yml` step name becomes "Pi 1.6.x".
5. **Tests and constants** (`32abb5fc0`):
   - `pi-extension-api.real-pi.test.ts` `VERIFIED_PI = "1.6.0"`.
   - The `testing/real-pi.ts` comment.
   - `apps/web/lib/shell/pi-commands.ts` `PI_VERSION = "1.6.0"` and its test.
     `BUILTIN_SLASH_COMMANDS` is identical in 1.6.0, so the mapping itself is unchanged.
6. **e2e** (`32abb5fc0`):
   - `e2e/run/20-checks.sh` waits for and asserts `^1\.6\.`.
   - The scripted agents in `e2e/gate1/agent.mjs`, `e2e/run/35-interrupted-runs.sh` and
     `36-approvals.sh` greet with `pi_version: "1.6.0"`.
7. **kaiju-exec** (`32abb5fc0`):
   - `kaiju-exec/search.ts` ported to Pi 1.6's grep and find, every item listed under ac-1.
   - `testing/fake-search-tools.ts` and `tools.pi-parity.test.ts` extended.
8. **Licences:**
   - `third-party-licenses.json` regenerated from the 1.6 image, then `pnpm licenses:update`
     (`691b1d9c9`).
   - `docs/licensing.md`: Pi re-checked at `v1.6.0`. The root `LICENSE` is MIT, every
     `@earendil-works/pi-*` package declares MIT, and the MCP SDK's MIT licence moved to
     `packages/mcp/THIRD_PARTY_NOTICES/` (`32abb5fc0`).
9. **Optional, for Chris to decide (not on the scratch branch):**
   - `"cacheWarming": "off"` in the guarded `settings.json` (`models/agent-config.ts`
     `GUARDED_CONFIG`), so a future `promptCache` on kaiju models cannot start idle warming between
     runs. The agent dir is created fresh for each Pi process and removed on exit
     (`pi/pi-launch.ts`, `threads/thread.ts`), so the `wx` write and the exact-content tamper check
     cannot meet an old `{}` file across an image upgrade. The tests that assert the content
     (`models/agent-config.test.ts`, `agent.models.test.ts` and the real-Pi redirect tests) need the
     new content.
   - An explicit `compat.supportsDeveloperRole` in `kaijuModel()` (see the system-role item).

## Docs

No guide change on this branch. It changes only the sandbox image's dependency lock and its checks;
nothing a member, admin or in-sandbox agent sees or can do changes.

For the adoption: `docs/guide/for-agents/working-in-a-sandbox.md` lists `find` and `grep` only by
name and purpose and says nothing about glob semantics, so it needs no change. The tool
descriptions the model sees come from Pi itself and already describe 1.6.
