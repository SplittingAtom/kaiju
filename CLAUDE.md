# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Kaiju is a self-hosted, Apache-2.0 conversational agent platform for one organization and its teams,
deployed only with Helm on k3s. The agreed spec (32 decisions, D1–D32) lives outside this repo (path
in `CLAUDE.local.md`). Decisions there are
final — do not re-litigate them. Kaiju inherits nothing from Catalyst Agents/Foundry.

The product was called Kobe until the rename (KOBE-745..754, `docs/specs/rename-kaiju.md`). Names
that existing installs persist keep the old name on purpose (ticket ids, Postgres settings, roles
and functions, signed and stored identifiers); `scripts/rename/allowlist.txt` lists every one, and
`node scripts/rename/guard.mjs` fails on any other.

Work is tracked in Hadron (project `kobe`, tickets KOBE-n; v1 was KOBE-1..65, four phases each closed
by a gate ticket).
Start each session by reading `docs/RUN-LEDGER.md` and running `scripts/hadron.sh ignite`; keep the ledger current.
Hand tickets to agents as in `docs/agent-prompt.md` (brief, model per job, short reports).
Several agents work in parallel: follow `docs/parallel-work.md` (worktree per ticket, per-ticket
ledger in `docs/ledger/`, tables in your area's `packages/db/src/tenancy/<area>.ts`, `db:rebase` for
migration conflicts).

**User-facing docs.** Every change to Kaiju must be evaluated for how it should be documented in the
user- and agent-facing guide (`docs/guide/`, served in the app at `/docs` and to agents as
`/llms.txt`, `/llms-full.txt` and `/docs/<slug>.md`). A change that adds, removes or alters
anything a member, admin or in-sandbox agent sees or can do updates the guide in the same PR
(new or changed pages, UI labels, the "For agents" pages); if no doc change is needed, say why in
the ticket ledger. Ticket briefs and reviews check this like tests. A user-visible change also
adds a release note in the same PR (`docs/release-notes/<YYYY-MM-DD>-<HHMM>-<slug>.yaml`, see
its README): the **What's new** dialog shows each member the notes since they last looked
(KOBE-1000). Notes are public product text (every member's bundle carries them, admin notes
too): no install details, no secrets. CI (`scripts/check-release-note.mjs`) fails a branch that
changes `docs/guide/**` without a release note, unless its ticket's ledger says
`release-note: none` and why.

## Commands

pnpm 12 is pinned via `packageManager`; if the global pnpm is older, prefix with `npx pnpm@12.30.1`.

```bash
pnpm install
pnpm build          # turbo; packages build before dependents (^build)
pnpm test           # vitest in every package (depends on ^build)
pnpm lint           # eslint flat config at repo root
pnpm typecheck
pnpm format:check   # prettier
pnpm license:check  # fails on deps outside MIT/Apache/BSD/MPL family, or a stale/missing inventory entry
pnpm licenses:update  # regenerates THIRD_PARTY_LICENSES.md and NOTICE
pnpm license:gate   # gate tickets: also fails while a license decision is pending

pnpm --filter @kaiju/server test                              # one package
pnpm --filter @kaiju/server exec vitest run src/core/app.test.ts   # one file
pnpm --filter @kaiju/server exec vitest run -t "healthz"      # one test by name

pnpm verify         # ticket agents: format + checks for what the branch changed (docs/parallel-work.md)
pnpm verify:full    # every package; DB suites too when KAIJU_TEST_DATABASE_URL is set
pnpm test:db        # Postgres suites (*.db.test.ts), need KAIJU_TEST_DATABASE_URL

pnpm images:check   # build every service image, assert non-root (needs Docker)
```

There is no local Docker engine on the dev Mac; build on a remote amd64 Docker host via `DOCKER_HOST`.
Host names, cluster access and the dev Postgres URL are in `CLAUDE.local.md` (gitignored, local only):
this repository is public, so infrastructure details never go into tracked files (CI checks this).

## Architecture

- **Workspaces:** `apps/web` (Next.js 16 + assistant-ui),
  `services/{server,sandbox-agent,mcp-proxy,egress-proxy,model-gateway}` (Node 24; server and
  mcp-proxy on Hono), `packages/protocol` (Kaiju Event Stream and other contracts shared by server
  and web), `packages/db` (Drizzle, RLS, cross-team probe suite), `packages/{cli,guide,telemetry,
session-token,address-policy,agent-file,skill-scanner}`, `tools/license-check`, `charts/kaiju` (Helm).
  `model-gateway` verifies sandbox session tokens and forwards inference to Bifrost.
- **Internal packages compile to `dist/`** and are consumed through `exports` → `dist`, so tests and
  typechecks of dependents need `^build` first (turbo handles this).
- **ESM everywhere**, TS `NodeNext` resolution: relative imports in services/packages use `.js` extensions.
  `apps/web` uses `Bundler` resolution.
- **Config is validated with zod at startup** (`src/config.ts` per service); invalid env fails fast.
- **Sandbox image:** `images/sandbox/Dockerfile` (Python 3.12 slim + Node 24 + Pi pinned 1.12.0 +
  `kaiju-sandbox-agent` + data stack from `images/sandbox/requirements.txt`); checks in
  `images/sandbox/test-image.sh <image>`; built, tested and Trivy-scanned by
  `.github/workflows/sandbox-image.yml` (fails on fixable CRITICAL).
- **Images:** one multi-stage Dockerfile per image, built from the repo root; the four Node services
  `server`, `mcp-proxy`, `egress-proxy` and `model-gateway` share `services/Dockerfile`
  (`docker build -f services/Dockerfile --build-arg SERVICE=<svc> .`; `sandbox-agent` ships in the
  sandbox image), web uses `apps/web/Dockerfile`, and `images/{orbit-eval,skill-scan}` have their own;
  `images/bifrost/Dockerfile` is not built (it only lets Dependabot track the Bifrost pin). Runtime `USER 1000:1000` (numeric, for `runAsNonRoot`). Node services
  ship via `pnpm deploy --prod --legacy`; web ships Next.js `standalone` output.

### Non-negotiables (enforced in review)

- k3s + Helm only — no `docker compose` anywhere, including dev (local dev and CI use k3d, k3s in Docker; Tilt drives the dev loop).
- Kaiju refuses to run agents without a gVisor or Kata RuntimeClass; never add a bypass mode. Check the
  RuntimeClass **handler** (`runsc`/`kata*`), not its name.
- Secrets never enter sandboxes: models via model-gateway → Bifrost with a session token, MCP via `mcp-proxy`, internet
  via `egress-proxy`.
- Every team table: `team_id NOT NULL`, `ENABLE` + `FORCE ROW LEVEL SECURITY`, policy on
  `current_setting('kobe.team_id')` set with `SET LOCAL` inside `withTeam()`. App connects as a non-owner
  role. The cross-team probe suite must stay green on every migration. Accepted exceptions, each
  setting the team only transaction-locally (`set_config(..., true)`):
  - (KOBE-120, user-approved 2026-10-10) the budget reservation functions (`kobe_reserve_budget` and
    friends) set the team themselves to stay one round trip; they are invoker-rights (never
    `SECURITY DEFINER`), pin `search_path`, and refuse when a different team is already in force.
  - (KOBE-697, user-approved 2026-11-20) `scanTeams()` in `packages/db/src/team-scan.ts` visits
    every team in one transaction of its own, setting each team in turn: refuses when a team or a
    user scope is already set, takes team ids only from `teams` (bound parameters), clears the
    setting before it returns.
  - (KOBE-697) the Site break-glass Workspace lookup in `packages/db/src/break-glass/portable-read.ts`
    (`workspacesOf`), inside `readPortableWithSiteBreakGlass()`'s own transaction, which refuses
    when a team or a user scope is already set: team ids only from `teams` (bound parameters),
    membership reads only, cleared before the audit writes.
  - (KOBE-697) the event-stream reader `inTeam()` in `services/server/src/event-stream/read.ts`, on
    its own pool, sends `BEGIN READ ONLY` and `set_config` as one simple query to save a round
    trip: the team id is interpolated only after an anchored UUID check and lowercasing, every call
    is a fresh transaction, and the setting ends with its COMMIT or ROLLBACK.
  - (KOBE-993, user-approved 2026-12-12) Skills QuickSetup: while the Site setting Setup mode is on
    (it turns itself off after 7 days), a Site admin may read and change skill placement in any
    Workspace without being a member: only skill metadata and installs (team_skills,
    team_skill_installs and their access, versions and approvals), never conversations, files,
    memory or other team data. Each Workspace is visited in its own transaction through
    scanTeams()-style rules (team ids only from teams, set transaction-locally, cleared before
    return, refused when a team is already set), every change is audited per Workspace as
    quick_setup.*, and refused when Setup mode is off. A guard test fails on any other caller.
    Extended by Chris 2026-12-12: it may also read team_members (read-only, user ids and roles
    only, to apply install answers) and read and change member_skill_enablements,
    team_skill_requests, team_skill_optouts and team_skill_blocks (skill install state only).
    Enforced in Postgres (KOBE-1092, Chris 2026-12-24): each visit runs under `SET LOCAL ROLE` to
    a NOLOGIN QuickSetup role granted only these tables (and the site-wide skill tables and audit
    insert the visit uses), RLS still applying; the guards are the second check.
    (`withQuickSetupTeam()` in `packages/db/src/quick-setup.ts`; the role's grants in
    `packages/db/src/tenancy/quick-setup-role.ts`; the guards are
    `packages/db/src/quick-setup-callers.test.ts` and the statement log in
    `services/server/src/skills/quick-setup/quick-setup-tables.db.test.ts`.)
  - (KOBE-1020/1027, user-approved 2026-12-20) Connector skill opt-out summary: the connector skill
    sync job, visiting each Workspace in its own withTeam() transaction (team ids only from
    teams), copies which Workspaces turned off each connector skill (team id and Workspace name
    only: no reason, no member, no other team data) from team_skill_optouts into the site-wide
    table connector_skill_optout_summary, refreshed on every sync and on each opt-out change. Only
    Site admins can read it, in the connector skill's Catalog page ('Turned off in N Workspaces'
    with their names). No other code writes or reads it; a guard test fails on any other caller.
    (Only `services/server/src/connectors/skill-sync/optout-summary.ts` names the table, called
    from `skill-sync/run.ts` and `skill-sync/workspace.ts` (writes), the Workspace deletion's
    `services/server/src/workspace-deletion/settlement.ts` (drops a deleted Workspace's rows) and
    `services/server/src/routes/site-connectors/skills.ts` (the Site admin read); the guard is
    `packages/db/src/connector-skill-optout-summary.test.ts`.)
  - No other code may set the team outside `withTeam()`: `packages/db/src/team-setters.test.ts`
    fails on any other tracked source, script or migration that does, or that names the setting
    other than to read it (tests excluded). Its allowlist also holds the migrations of the budget
    functions and migration `0047_budgets_rls.sql`, a one-off backfill that set the team per team
    at migration time (KOBE-42).
- (KOBE-934, user-approved 2026-12-09; spec `docs/specs/site-member-credentials.md`) **User
  tables** are a second documented exception to the every-team-table rule: a member's own rows
  (today `member_connector_credentials`, their Site-level connector credentials, and
  `agent_suggestion_state`, their agent-suggestion throttle and opt-out, KOBE-1097), listed under
  `user` in `packages/db/src/tenancy/<area>.ts`. Each has `user_id uuid NOT NULL`, `ENABLE` +
  `FORCE ROW LEVEL SECURITY` and exactly the policy `user_isolation` on
  `current_setting('kaiju.user_id')`, no break-glass policy, and a fixture in the cross-user
  probe suite (`packages/db/src/user-probe.db.test.ts`); never readable by another member, a
  Workspace admin or a Site admin. Only `withUser()` in `packages/db/src/with-user.ts` sets the
  setting (`set_config(..., true)`), and it refuses inside `withTeam()` or another `withUser()`
  (`withTeam()` refuses inside it). `packages/db/src/user-setters.test.ts` fails on any other
  setter or mention of the setting and on any `withUser()` caller not on its reviewed allowlist
  (each passes the acting member's own id, the verified sandbox principal's, or a lifecycle job's
  target). Secrets are sealed with AAD bound to user + connector.
- (KOBE-741, user-approved 2026-11-21) `run_usage` is append-only except for the retention sweep:
  only `services/server/src/retention/table-sweeps.ts` may set `kobe.run_usage_retention`
  (transaction-locally, `set_config(..., true)`), which lets it delete rows older than 90 days.
  `packages/db/src/run-usage-retention-setting.test.ts` fails on any other tracked source, script
  or migration that names the setting, including names built up from parts (its defining
  migration `0239_run_usage_retention.sql` and tests excluded; `secret-box.ts` is allowlisted
  only because its label `kobe.${purpose}` matches the name pattern).
- (KOBE-792, user-approved 2026-11-29; spec `docs/specs/delete-workspace.md` decision D9) The
  immutable and append-only team-table guards (`run_usage`, `model_spend_daily`, immutable agent
  versions and the other `*_delete` triggers of migration 0267) also let a DELETE through while
  `kobe_team_deleting(team)` is true, i.e. that Workspace's `teams.state` is `deleting`, which
  only the `teams` guard trigger (0266) can set after approval, the grace period and the legal-hold
  check. UPDATE stays refused; `audit_log` and the hold-copy guards are unchanged.
  `packages/db/src/team-deleting-guards.db.test.ts` fails if any other function, trigger, policy,
  view, default or check calls `kobe_team_deleting`.
- (KOBE-823) Both guards above scan the whole repo from inside `@kaiju/db`, so `@kaiju/db#test` is
  never cached (`turbo.json`, pinned by `packages/db/src/repo-guards-uncached.test.ts`): a cached
  pass would hide a violation planted outside `packages/db`. Do not re-enable its cache.
- Server decides every tool call; approvals are HMAC-signed over (run_id, tool_call_id, canonical input).
  No approval bypass.
- Pi `1.12.x` in RPC mode behind `kaiju-sandbox-agent` (moved from 1.11.x by KOBE-1163,
  user-approved 2026-12-29; from 1.10.x by KOBE-1142,
  user-approved 2026-12-27 at the final gate KOBE-1079; from 1.6.x by KOBE-1046,
  user-approved 2026-12-27 at the final gate KOBE-1079; from 1.4.x by KOBE-890, user-approved 2026-12-05 after the KOBE-855
  evaluation), which dials out over WSS; sandboxes accept no
  inbound connections. `pi-server` is not used in v1.
- No Redis: Postgres `LISTEN/NOTIFY` for fan-out hints; Postgres is always the durable record.
- Dependencies MIT/Apache/BSD/MPL only; exceptions documented in
  `tools/license-check/license-exceptions.json` (and the images' `license-exceptions.json`), each
  with `approvedBy`/`approvedOn` from Chris or `pending: "gate review"`. `sharp` is excluded (LGPL libvips).
- Every third-party component has an entry in `THIRD_PARTY_LICENSES.md` (generated with `NOTICE`
  by `pnpm licenses:update`; policy in `docs/licensing.md`). Adding a dependency: run
  `pnpm licenses:update` and commit the result. Adding an image, chart component or external
  service: add a row (or a `chartValues` key) to `tools/license-check/inventory.yaml` first.
  Changing an image's Python/npm packages: refresh `images/<image>/third-party-licenses.json`.
  Outside the family: add the entry with `pending: gate review` and a reason and keep working;
  never stop to ask (it is a warning, not a failure). `pnpm license:check` fails only on anything
  stale or missing; gate tickets run `pnpm license:gate`, which fails while anything is pending,
  and clear the pending list with Chris.

### Version pins worth knowing

- TypeScript is pinned to `~6.0` because typescript-eslint does not support TS 7 yet.
- agent-sandbox on the cluster is v1.0.15 (from v1.0.4, KOBE-1073, user-approved 2026-12-27); its CRDs are served as `v1beta1`
  (`agents.x-k8s.io/v1beta1` Sandbox, `extensions.agents.x-k8s.io/v1beta1` SandboxWarmPool/Template/Claim).
