# Operator and internal docs review, 2026-12 (KOBE-1051 part B)

Scope: KOBE-1051 items 2 (operator docs) and 3 (internal docs and `CLAUDE.md`), reviewed against
`main` after the 2026-12 code review lanes. The guide (`docs/guide/**`, part A) and the specs and
ledgers (part C) are reviewed separately.

Method: inventories taken from the code and diffed against each document. The inventories were
chart values (`charts/kaiju/values.yaml`, `values.schema.json`, templates), the env vars each
service's zod config reads (`services/*/src/config.ts`), root and package scripts, operator CLI
subcommands (`packages/cli`, `services/server/src/cli`), the metric catalogue
(`packages/telemetry`), span names, rate limits and audit event types. Gaps are fixed in this PR
unless listed under **Open**.

## Summary

| Area                                 | Fixed | Open |
| ------------------------------------ | ----: | ---: |
| `install.md` and chart values        |     2 |    2 |
| metrics, tracing, rate limits        |    15 |    2 |
| approvals, backup-restore, licensing |     2 |    0 |
| audit-log (prose)                    |     2 |    1 |
| internal docs (development, gates …) |    16 |    4 |
| `CLAUDE.md`                          |     4 |    4 |

`docs/audit-log.md`'s generated event table is current
(`pnpm --filter @kaiju/db audit:doc` reported no change). `pnpm license:check` passes:
`THIRD_PARTY_LICENSES.md` and `NOTICE` are up to date, and 3 rows are pending gate review (KOBE-1071
sandbox wheels, for the final gate). There is no chart README: `docs/install.md` is the chart's
documentation, and `values.yaml` comments document each key.

## Operator docs

### install.md and charts/kaiju/values.yaml

- Fixed: about 60 operator-facing values had no mention in the doc. They are now in a new **Other
  chart values** table with their defaults: image tag and pull policy, ingress class, S3 region and
  path style, external Postgres keys, server timings, model defaults, uploads, the skill mirror
  identity, scheduler, hibernation, workspace sync, evals and scan, model gateway, MCP and egress
  proxy limits, embeddings context, `metrics.teamLabel`, telemetry and audit forwarding.
- Fixed: Prerequisites now state what the chart pins: Bifrost v2.9.1 by digest, Pi 1.10.0, and
  agent-sandbox v1.0.4 (`v1beta1` CRDs). They also add rows for the CloudNativePG operator (only
  with `postgres.mode=cnpg`) and Node 24 (development only).
- Checked, no change: there are no stale keys. Documented defaults match `values.yaml`, and the
  comments match the schema and templates. Every `KAIJU_*` name exists. All upgrade-note paths,
  scripts and CLI subcommands exist, as do the links and anchors.
- Open: the repo sets no minimum CloudNativePG operator version. The doc says "any release serving
  `postgresql.cnpg.io/v1`, 1.26 or later for the Barman Cloud plugin". **Question for Chris:**
  should there be a floor?
- Open (deliberate): resources, PDB and topology-spread leaves, alert thresholds, `systemHealth.*`
  and `cnpg.parameters.*` are not listed one by one. Their `values.yaml` comments cover them.
  Schema-only keys are map-typed or defaulted in templates, which is intended.

### metrics.md

- All 42 catalogue metrics match by name, type and labels.
- Fixed: the `kaiju_job_runs_total` task list now has `workspace-deletion-notices` and
  `smart-starters`.
- Fixed: the label allowlist text now has `process`.
- Open: per-label enum values (wire refusal reasons, send steps) were not re-derived one by one.

### tracing.md

- Fixed: the span list now has `app_call.decide|credential|audit|proxy` and `mcp.upstream`.
- Checked: the `telemetry.*` values, relay and frame limits and the audit key match the code.

### rate-limits.md

- Fixed: 14 stale `charts/kaiju/values.yaml:N` references, plus `_helpers.tpl` and `wire.ts` line
  references.
- Fixed: added three missing limits: kernel and editor variables (60/min), dictation (20/min) and
  context starter chips (20/min).
- Open: about 200 `path:line` references drift with every edit. **Question for Chris:** drop the line
  numbers and keep only paths and symbol names?

### approvals.md

- No gaps. The TTLs, sizes, routes, signing (HMAC over run id, tool call id and canonical input),
  file paths and tests match the code.

### backup-restore.md

- Fixed: the CLI's `KAIJU_S3_FORCE_PATH_STYLE` and `KAIJU_S3_PREFIX` were undocumented.
- Checked: the other operator CLI commands (`projects restricted`, `sso allow-local-sign-in`,
  `workspace deletion-status|deletion-resume`) are documented in `install.md`.

### licensing.md

- Fixed: the skill-scan image was missing from the Checks table, the `assert-image-licenses` list
  and the image-report example.

### audit-log.md (hand-written prose)

- Fixed: "What later tickets must record" said those tickets were not on `main`. It now says the
  table is history and names the suggested events that differ from the generated table
  (`tool.called` is `mcp.tool_call`, and `skill.published`, `skill.blocked` and
  `sandbox.volume_purged` have no event).
- Fixed: the doc said "SIEM forwarding will carry the same anchors". The forwarder sends no anchor
  lines: forwarded events carry `hash` and `prev_hash`.
- Open: the history table could be deleted outright. It is kept for context.

## Internal docs

- `development.md`: fixed. Tilt also builds `model-gateway`, and the e2e shard list now points at
  the `e2e.yml` matrix.
- `parallel-work.md`: fixed the migration plan path (`packages/db/scripts/migration-plan.mjs`).
  Open: `.gitattributes` also puts the union merge driver on the admin nav index files, and the doc
  names only two files. This is harmless.
- `release-notes/README.md`: fixed. `release-note: none` must be in the ticket ledger that the
  branch changes, and only the marker is checked, not the reason.
- `docs/gates/**`: fixed in 11 gate docs. Runnable commands used pre-rename `KOBE_*` env names, and
  each `KAIJU_*` replacement was checked to exist in code. Also fixed a broken probe link in
  gate-7c and two moved test paths in gate-7a and gate-7d. Release names, namespaces and version
  numbers of their date are history and were left.
- `docs/design`, `docs/perf`, `docs/releases`, `RUN-LEDGER.md`: links and commands resolve, so no
  change. The Pi 1.0.x-era statements and dated `KOBE_*` names in ledger history were left as
  history.
- Open: `agent-prompt.md` says ticket implementation runs on Sonnet, while
  `development-process.md` says Opus since 2026-10-11. **Question for Chris:** which is current?
- Open: the header comment of `packages/guide/src/release-notes.ts` still describes the old
  `<date>-<slug>.yaml` naming and sort rule (stale since KOBE-1010). It is code and outside this
  docs PR.

## CLAUDE.md

Verified against the code:

- **Pins:** TypeScript `~6.0.3` (typescript-eslint 8.73 still caps at `<6.1.0`), Pi 1.10.0, pnpm
  12.30.1, Node 24, and agent-sandbox v1.0.4 with `v1beta1` CRDs.
- **Commands:** every `pnpm` script named and the example test file exist.
- **Architecture facts:** the `NodeNext`/`Bundler` resolution, `USER 1000:1000`, the `standalone`
  output and the `@kaiju/db#test` uncached rule hold.
- **Licence and image checks:** the `sharp` exclusion, the image licence files and the
  sandbox-image Trivy gate (fixable CRITICAL) hold.
- **Tenancy exceptions:** every file path and guard test exists, and so do the migrations
  0047/0239/0266/0267, the functions, the settings and the callers. The opt-out summary table is
  named only in `optout-summary.ts`, which the four listed modules call.

Fixed (factual drift only):

- Hadron tickets: "KOBE-1..65" now reads "KOBE-n; v1 was KOBE-1..65".
- Commands: added `pnpm verify`, `verify:full` and `test:db`.
- Workspaces: added `services/model-gateway` and the other packages (`cli`, `guide`, `telemetry`,
  `session-token`, `address-policy`, `agent-file`, `skill-scanner`). Hono is used by server and
  mcp-proxy only.
- Images: named the four services that share `services/Dockerfile` (server, mcp-proxy,
  egress-proxy, model-gateway; sandbox-agent ships in the sandbox image) and the other images
  (orbit-eval, skill-scan, plus `images/bifrost`, which is never built and only exists for the
  Dependabot pin).

Open: user-approved wording, not changed. Each is a question for Chris:

1. **User tables exception (KOBE-934).** It says "today only `member_connector_credentials`".
   `agent_suggestion_state` is a user table too, since KOBE-1097 (migration
   `0329_agent_suggestion_state_rls.sql`, listed under `user` in `packages/db/src/tenancy/agents.ts`).
   Update the parenthetical?
2. **"Tilt against k3s; k3d only in CI".** The Tiltfile deploys only to a `k3d-*` context (or the
   one named in `KAIJU_DEV_CONTEXT`), and `scripts/dev-cluster.sh` creates a k3d cluster "used by
   the dev loop and CI e2e". Reword the non-negotiable to match, or is k3d for dev intended to go?
3. **"models via Bifrost with a session token".** Sandboxes reach Bifrost through `model-gateway`,
   which verifies the session token and forwards with the member's virtual key. Name the gateway?
4. **Pi 1.10.x (KOBE-1046)** is still marked "PENDING Chris's approval".

No infrastructure details were added to any tracked file (`scripts/check-public-hygiene.sh`
passes).
