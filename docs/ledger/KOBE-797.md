# KOBE-797: DW-10: Status and resume CLI, metrics, runbook and docs

<!-- Keep under ~150 lines: decisions and links to evidence, not pasted logs. -->

- **Status:** merged (PR #766); earlier: in review (branch committed, not pushed)
- **Branch / worktree:** `group-168-dw10-cli-docs` in `../Kobe-g168`, stacked on
  `group-167-dw9-settlement` (DW-9, with DW-8, DW-7, DW-6); DW-4 (`group-163-dw4-console-ui`,
  PR #761) not merged here, its docs read so nothing contradicts them
- **Spec:** `docs/specs/delete-workspace.md` §5.15 (CLI, admin MCP), §5.16, §5.17, D10, D16, D20

## Decisions

- **The CLI calls the API, not the database** (spec §5.15: "call the API as a Site admin").
  `packages/cli/src/site-api.ts`: `KAIJU_PUBLIC_URL` + a Site admin's Better Auth session cookie
  value (`KAIJU_SESSION_TOKEN_FILE` or `KAIJU_SESSION_TOKEN`, never argv; a pasted
  `name=value` pair is accepted; printable ASCII without `;`, `,`, space, so no header injection;
  messages never echo it). Sent as both cookie names (plain and `__Secure-`), with the site's
  `Origin` on POSTs (the server's CSRF check), `redirect: "error"`. Works with SSO and 2FA
  sessions (no password sign-in). No new server auth mechanism (no API tokens exist).
- **Resume = the console's `POST …/deletion/confirm`**, so `site.teams.delete`, the `teams` guard
  (approval rule, legal holds: 42501 → 403 `not_allowed`, KH001 → 409) and the
  `governance.workspace_deletion.resumed` audit event apply unchanged. The CLI sends it only for
  `deleting` + `halted`, or `pending_deletion` with `approval.confirmationNeeded` (DW-4's field; on
  this branch absent, so pending is refused locally); otherwise it sends nothing.
- **Status** projects the API's deletion view to state, grace end, step, started, waiting, halt,
  failures, next attempt, last error, rows per step, objects deleted/left, stuck namespace,
  failed check, deleted at. No people, reason or kept keys (console has those). Without a slug:
  every Workspace not `active`. Targets: slug or team id (a deleted Workspace's slug is released).
  `--json` prints the projection.
- **No request/approve/deny/withdraw/cancel subcommand** (ac-2): `parseCommand` refuses them,
  the module exports only `deletionStatus`, `resumeDeletion`, `formatDeletionStatus`.
- **Metric added:** `kaiju_workspace_deletions{state}` (`requested` = active with a request,
  `pending_deletion`, `deleting`, `deleted`), set with the halted gauge on each leader pass
  (`state` already allowlisted). The spec's other metrics exist (DW-6/7/8). Starter dashboard:
  new **Workspace deletion** row (state, halted + stuck, rows/objects per minute); a telemetry test
  checks every metric the dashboard queries is defined.
- **Admin MCP (D20):** `site_teams_list` now returns `state` and `delete_after` (null until DW-4's
  list field lands; parsed optionally). A unit test pins that no site tool is named `delet*`,
  routes to `/deletion` or sends `workspaceDeletionRule`.
- **install.md:** section renamed "Workspace deletion" (overview, paused, backups, logs and
  metrics), subsections "Status and resume from the command line", "Namespaces" (DW-8's text),
  "Troubleshooting a workspace deletion" ("A deletion halted" new; DW-8's "A namespace stays
  Terminating" kept; the stuck email's "troubleshooting section" wording now matches). Upgrade
  notes bullet. Anchors updated.

## Docs (§5.17 checklist)

| Doc                                                                                                                     | Where                                                                                                                                              |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| site-admin.md                                                                                                           | CLI paragraph, legal-hold bullet (D10). "No way to delete" already gone (DW-3); Teams UI, dialog, Deleted filter, rule setting, backups line: DW-4 |
| memory.md                                                                                                               | DW-9 (proposals paragraph)                                                                                                                         |
| reference/retention-and-deletion.md                                                                                     | backups keep data until they age out, export before the date (ac-4); accounts stay active (DW-3)                                                   |
| team-admin.md banner, getting-started member note, For agents (`working-in-a-sandbox.md`, `workspace_pending_deletion`) | DW-4 (not touched here, to avoid duplicates)                                                                                                       |
| glossary                                                                                                                | DW-3 (Pending deletion, Workspace deletion approval)                                                                                               |
| troubleshooting.md                                                                                                      | new entry for the read-only refusal message                                                                                                        |
| audit-log.md                                                                                                            | D10 rule in "Legal hold" ("install admin" → "site admin"); `audit:doc` up to date (no new event)                                                   |
| backup-restore.md                                                                                                       | "A deleted Workspace in backups"                                                                                                                   |
| install.md                                                                                                              | above                                                                                                                                              |
| admin-from-a-conversation.md                                                                                            | deletion stays in the console; `site_teams_list` shows state                                                                                       |
| legal-hold docs (D10)                                                                                                   | audit-log.md, site-admin.md legal-hold bullet                                                                                                      |
| release notes                                                                                                           | `docs/releases/README.md` (unreleased), guide `whats-new.md`                                                                                       |
| metrics.md                                                                                                              | new gauge row, dashboard row                                                                                                                       |

`/llms.txt`: no new page (it lists every guide page; `@kaiju/guide` and `apps/web` docs tests pass).

## Review g168 (fixed, additive commit)

- M1 (DW-4 Resume / `deletionStep`): left to the coordinator at the DW-4/DW-6 merge, as asked.
- L1: requests go to `KAIJU_API_URL` (a port-forward) when set; `Origin` is always
  `KAIJU_PUBLIC_URL`; a 403 `forbidden_origin` says the public URL must be exact. Documented.
- L2: plain http to a non-loopback host is refused unless `--insecure-http` (then it warns).
- L3: `sessionFileWarning` warns on a group/world-readable token file (like `keyFileWarning`).
- L4: the recorder test pins `redirect: "error"` on every call.
- L5: a replica that does not take the leader lock (or is paused) zeroes every deletion gauge
  (`deletion-job-gauges.test.ts`), so `max()` reads the leader; metrics.md rows updated.
- I1: the list without a slug skips deleted Workspaces unless `--all`; includes active ones with a
  request (`deletionRequested`, DW-4's list field). I2: the text output strips C0/C1 control
  characters. I3: "withdraw" aligned; session wording says use keeps it alive.

## Open questions (for Chris or the coordinator)

- **DW-4 merge:** DW-4 sets `actions.confirm` only for a pending Workspace whose released hold
  needs a confirmation, so a **halted `deleting`** deletion gets no Confirm/Resume action in the
  console, and `deletion-job.db.test.ts` (DW-6, expects `actions.confirm` true while halted) will
  fail after the merge. Suggest `confirm: (confirmationNeeded || (deleting && progress.halted)) &&
mayAct && clear`.
- DW-4's team list `deletionStep` reads `deletion_progress->>'step'`, but DW-6 stores `unit`
  (`table:threads`, `step:kubernetes`): it will be null. Map with `progressView` on merge.
- The session-cookie hand-off is the only way a CLI can act as a person today; a personal API
  token feature would make it smoother (not in scope).

## Evidence (acceptance criteria → test or command output)

- ac-1: `packages/cli/src/workspace-deletion.test.ts` (status fields and text, by slug/id/list,
  stuck namespace and failed check, resume sends exactly GET teams, GET deletion, POST confirm;
  refuses and sends nothing when not halted; passes the server's refusal); `site-api.test.ts`
  (settings, cookie + Origin, errors without the token, unreachable);
  `services/server/src/workspace-deletion/cli-resume.db.test.ts` loads the CLI modules against
  the real app: status as a Site admin; a member refused 403; under `owner_only` a Site admin's
  resume is refused by the guard (403 `not_allowed`, nothing written, no audit), the owner's
  writes `deletion_confirmed_by` and one `.resumed {confirmed: true}` as the owner; under
  `two_admins` an admin resumes; a running deletion sends nothing.
- ac-2: `config.test.ts` "has no command to request, approve, deny, withdraw or cancel" (and
  USAGE lists only the two); `workspace-deletion.test.ts` "what the CLI cannot do";
  `kaiju-mcp/site-tools.test.ts` (no admin tool either).
- ac-3: docs table above; guide tests 33 passed, web docs tests 6 passed.
- ac-4: `reference/retention-and-deletion.md`, `backup-restore.md`, `install.md`, `whats-new.md`,
  release note.
- Metric: `deletion-job.db.test.ts` (hold test) checks `kaiju_workspace_deletions` equals the rows
  per state (failed before the gauge existed); `catalog.test.ts` dashboard test (failed first).
- Runs (2026-11-29): `@kaiju/db` build, `audit:doc` up to date; typecheck + lint cli, telemetry,
  server, chart; unit: cli 122, telemetry 90, server 4841, chart metrics 14; DB: workspace-deletion
  dir + `kaiju-mcp-site` + `workspace-state-jobs` 8 files / 99 tests; rename guard, site wording,
  public hygiene, prettier ok.
