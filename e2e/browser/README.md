# Browser suite (against a deployment)

Playwright specs for the chat surfaces of v1.1 Phase A/B, run in a real browser against a running
Kaiju: scroll follow, the steering panel, the context gauge, Compact now, root edit, Regenerate
with another model, Fork to a new thread, the theme toggle with its popups, the rail's
row menus with the header rename (KOBE-292), auto-titles with the rail's hover card
(KOBE-219), pin, archive and move to project (KOBE-220; it creates a project, so the member
must be allowed to, and archives it afterwards), and sharing with the team between two members
(KOBE-221; needs `KAIJU_USER2`, skipped without it), and follow-up chips behind the team switch
(KOBE-222; `KAIJU_USER` must be a team admin; it turns the switch on and off again), and `@file`
mentions (KOBE-223; it drops a small file into the member's `uploads/` and deletes it at the
end), and thumbs up and down on an answer with a reason and a comment (KOBE-275). It runs in CI only as Gate 5
(below) and is not a pnpm workspace package: it has its own `package.json` and `package-lock.json`
(`@playwright/test` 1.55.0, Apache-2.0).

Every spec starts its own conversation, talks to the deployment's real models with short prompts
("No tools. Reply with the single word ALPHA.") and moves the threads it created to Trash at the
end. A full pass spends real tokens (Compact now sends one ~30k-token turn) and takes a few minutes
(3 min on gate1), mostly waiting for runs.

## Gate 5 (KOBE-227)

`e2e/gate5.sh` runs these specs, grouped by user story U17–U24, plus `tests/gate5/` for the
criteria they leave out, and gives one verdict per story (docs/gates/gate-5.md). In CI (shards
`gate5-a`, `gate5-b`) it runs them against k3d with the scripted fake model: `KAIJU_FAKE_MODEL=1`
makes the specs use its prompts (`tests/support/gate5.ts`), and `KAIJU_BROWSER_MAP=host:port` makes
Chromium reach the site's host through a port-forward. `KAIJU_BROWSER_RESULTS` moves the JSON report.

## Run it

```bash
cd e2e/browser
npm ci
npx playwright install chromium   # once, unless you use the Playwright container below
KAIJU_BASE_URL=https://kaiju.example.org KAIJU_USER=member@example.org KAIJU_PW='…' npx playwright test
```

| Variable          | Meaning                                                                                                                                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `KAIJU_BASE_URL`  | The deployment's URL (required).                                                                                                                                                                                                                                               |
| `KAIJU_USER`      | A member who can sign in with a password, can run conversations and (for the theme spec) can open the team admin console.                                                                                                                                                      |
| `KAIJU_PW`        | That member's password. Pass it from a secret store; never write it to a file or a log.                                                                                                                                                                                        |
| `KAIJU_USER2`     | A second member of the same team (password sign-in, only that team), for the sharing spec; optional.                                                                                                                                                                           |
| `KAIJU_PW2`       | That member's password; same rules as `KAIJU_PW`.                                                                                                                                                                                                                              |
| `KAIJU_USER3`     | Another Team admin of the same team (password sign-in) who confirms in the Site proposals spec, so `KAIJU_USER` may decide; without it that spec skips. The Travel spec (KOBE-1214) needs this account to be a contributor instead: change its Workspace role between the two. |
| `KAIJU_PW3`       | That admin's password; same rules as `KAIJU_PW`.                                                                                                                                                                                                                               |
| `KAIJU_LONE_USER` | A password account in no Workspace, for the full workspace deletion spec (ac-5); optional.                                                                                                                                                                                     |
| `KAIJU_LONE_PW`   | That account's password; same rules as `KAIJU_PW`.                                                                                                                                                                                                                             |
| `KAIJU_WORKERS`   | Specs in parallel (default 1: each one starts a sandbox and spends tokens).                                                                                                                                                                                                    |

One spec: `npx playwright test theme` (by file name) or `-g "Compact now"` (by title). The
**Regenerate with** spec skips itself when the team has only one enabled model.

Without a local browser, run the same command in the matching image,
`mcr.microsoft.com/playwright:v1.55.0-noble`, with the three variables passed through
`docker run -e KAIJU_BASE_URL -e KAIJU_USER -e KAIJU_PW …`.

## Reachability benchmark (KOBE-1155)

`reach/bench.reach.ts`, on demand only (not in the suite or CI): three signed-in sessions converse
with the agent at once (short turns, and every fourth a Python turn with a large output and a
chart), open the Threads panel and read the context viewer's data, idle between turns with the
page and its event streams open, while an API loop polls `/v1/me`, `/v1/threads` and the thread. It counts every
failed request by kind (`network` = status 0 without an abort, `aborted`, `5xx`) and source (the
browser's network log, the page's own `fetch`, the API loop) and every "Kaiju is unreachable" the
page shows (with where it showed), and prints `REACH {json}` lines and a `REACH-SUMMARY` block.

```bash
npx playwright test -c playwright.reach.config.ts -g steady   # 22 min, gaps of 30-90 s
npx playwright test -c playwright.reach.config.ts -g restart  # 14 min; restart the server and
#   web Deployments (kubectl rollout restart) a few minutes in, from another shell
npx playwright test -c playwright.reach.config.ts -g idle     # 18 min, gaps of 200-260 s
```

`KAIJU_REACH_MINUTES` and `KAIJU_REACH_SESSIONS` (default 3) override the length and the sessions.
Browser aborts (`net::ERR_ABORTED`: prefetches and beacons cut by a navigation) are normal; the
numbers to watch are `network`, `5xx` and `dom/shown`. Each session's threads go to Trash.

## Files panel stays current (KOBE-599)

`files-refresh.spec.ts`: Refresh files syncs the running sandbox first (the agent writes a file
inside a run that keeps going, and Refresh shows it before any run-end or periodic push; each
Refresh is checked against the server's listing first, so a periodic push that lands in between
fails the test with "run again" instead of passing silently), and the open panel lists again
by itself after an upload from another tab, the agent's push after a run, and a new file in a
mounted project, keeping open folders open. Creates `kobe-599-*` folders and one project
(`KAIJU_USER` must be allowed to create projects) and deletes them. Two short model turns:
`npx playwright test files-refresh`.

## Files tree (KOBE-304)

`files-tree.spec.ts` uploads three small files into a new folder of the member's workspace, opens
it in the rail's Files tree with the keyboard, checks the ARIA tree, the type icons and the 26 px
rows, saves screenshots of the tree in light and dark (`test-results/.../files-tree-*.png`),
renames a file with F2, moves it by drag and drop and with Move to…, checks that a name clash is
refused, and deletes the folder at the end. No tokens: `npx playwright test files-tree`.

## Shared folders (KOBE-1204)

`shared-folders.spec.ts` makes a shared folder from the **+** of the rail's Shared Folders section,
adds two files on its page (one version), deletes one and restores it from History, looks at
People, Used in and Settings, then opens a file from the rail with the keyboard and checks the
section on a phone. With `KAIJU_USER2`/`KAIJU_PW2` (a plain member) it also checks that a reader
sees no way to change the folder or create one. It archives the folder at the end (its history
keeps it from being deleted) and puts the rail's layout back. No tokens:
`npx playwright test shared-folders`.

## Shared folders, release checks (KOBE-1214)

`shared-folders-travel.spec.ts` is the Travel story with three members: `KAIJU_USER` (a Team admin)
shares a My files folder and attaches it to new conversations; `KAIJU_USER3`, whose Workspace role has
to be **contributor** for this, uses it in a project, saves an itinerary there and a file to the
folder; the owner's second project and the plain member `KAIJU_USER2` get that file; the member can't
change the folder until named; two people change one file. It fails at once when a role is different,
changes no role, and skips without the accounts: a skip proves nothing. For a few minutes every new
conversation in the Workspace gets the folder; with five such folders already, it stops. Six short
model turns: `npx playwright test shared-folders-travel`.

`shared-folders-poisoned-file.spec.ts` puts a file in a folder that tells agents to copy it into every
other one, with saves to its own folder remembered for the conversation. The model reads it (what it
did is an annotation in the report, not a check), then the same calls are made on instruction: into
another attached folder a card, into one that isn't attached a refusal, a delete always a card. Eight
short model turns: `npx playwright test shared-folders-poisoned-file`.

Both remove what they made and need approval mode **Ask on write** and a Workspace rule list that
doesn't name `save_shared_files`.

## File editor (KOBE-463)

`file-editor.spec.ts` uploads `kobe-463-*/notes.md` into the member's workspace, opens it from the
Files tree, edits it in Raw and saves, saves over a version that changed meanwhile (the conflict
notice; nothing is overwritten) and reloads, checks the composer's Viewing chip, then asks the agent
for one `propose_file_edit` call (one short turn; with `KAIJU_FAKE_MODEL=1` the fake's `tool:` line),
accepts one change and rejects the other in the inline diff and commits. It deletes the folder at
the end. Needs the deployment's sandbox agent with `file_edits` (KOBE-462) and no `ask-all` approval
mode for the team; run it pinned to the member's team: `KAIJU_TEAM=team1 npx playwright test
file-editor`.

## Agent opens a file (KOBE-484)

`open-file.spec.ts` uploads `kobe-484-*/notes.md` into the member's workspace, asks the agent to
open it (one short turn; with `KAIJU_FAKE_MODEL=1` the fake's `tool: open_file` line), and expects
the "Opened notes.md" card and the file's tab open by itself in the editor with Rendered and Raw.
It deletes the folder at the end. Needs a deployment whose sandbox agent registers `open_file`
(`file_edits`) and no `ask-all` approval mode: `KAIJU_TEAM=team1 npx playwright test open-file`.

## Resizable rail (KOBE-305)

`rail-resize.spec.ts` drags the handle on the rail's right edge to 400 px, checks the width is
saved per user (a second browser context gets it) and survives a reload, Home/End (200 and 560 px at 1280), Mod+B collapse and expand (the width comes
back), double-click back to 280 px, no handle at 960 and 390 px, and, with a file tab open in the
canvas, that End stops at 520 px so the conversation keeps 400 px and the column 360 px.
Screenshots in light and dark (`test-results/.../rail-resize-*.png`). It uploads one small file
and deletes it at the end, and puts the member's stored rail width back as it found it; no
tokens: `npx playwright test rail-resize`.

## Remembered approvals (KOBE-289)

`remember-approvals.spec.ts` makes the agent write and share a small file, remembers the
share_file approval for "this conversation", checks the next share runs without a card and its
tool card says "Allowed by your rule (this conversation)", finds the rule on My area, Approvals and
on the team Policy page, revokes it there and checks the next share asks again (denied). It
revokes the signed-in member's share_file rules at the start (any scope: one made by hand would
skip the first card) and any it left at the end. `KAIJU_USER` must be a team admin, with the team's
remember limits allowing "this conversation"; a few short model turns:
`npx playwright test remember-approvals`.

## MCP App frame isolation (KOBE-437)

`app-frame.spec.ts` loads one of the member's live MCP Apps through Kaiju's member frame route in
a `sandbox="allow-scripts"` iframe, keeps the deployment's real response (status and the header
CSP) and replaces only its body with a hostile probe (`tests/support/app-frame-probe.ts`). From
inside the frame, `fetch` (remote and Kaiju), `XMLHttpRequest`, `WebSocket`, a remote image, a
form post, `window.open`, top navigation, `document.cookie`, storage and the parent's DOM must
all fail, and each network attempt must be a CSP violation (not just an unreachable host). It
needs an app the member can open (`KAIJU_APP_ID`, or the first of `GET /v1/team/apps`) and skips
without one, unless `KAIJU_REQUIRE_APP=1` (set it at gates), when it fails. It keeps the route's
own WebRTC guard script before the probe, runs the probe a second time in an iframe without the
`sandbox` attribute (the header alone must isolate it), checks the CSP by parsing it, and records
what the browser does with `RTCPeerConnection` (a `webrtc` annotation). `KAIJU_ALL_BROWSERS=1`
adds Firefox and WebKit projects for this spec (`npx playwright install firefox webkit` once).
No tokens; it changes nothing: `npx playwright test app-frame`.

`lakehouse-drop.spec.ts` (KOBE-551) drops a Lakehouse Picker item on the composer (a synthesized
drag with the picker's two types) and checks the chip (no text, as for a click), a refused
invalid item and the `references` of the send; one short model run. In Firefox too with
`KAIJU_ALL_BROWSERS=1 npx playwright test lakehouse-drop --project chromium --project firefox`.

## The Kaiju Explorer Gate (KOBE-441)

`gate-apps/explorer.spec.ts` drives an MCP App in the conversation (the model's call renders it in
the tool card; one app call per click; the context chip; "Use in chat" inserts and never sends;
the send carries the fenced block; reload rebuilds with no app call; Expand and back), then from
the rail (a card with no run that the next run sees; a launch during a run waits as a chip), the
test app's probes (fetch out, `ui/open-link`, the write tool: k3d only) and that no credential is
in any answer the browser received. One spec for both runs: `KAIJU_APPS_CONNECTOR` (default
`e2e-apps`), `KAIJU_APPS_OPEN` (the prompt), `KAIJU_APPS_PATH` (tree items to click, comma
separated), `KAIJU_APPS_ITEM_ROLE` (`button` or `treeitem`), `KAIJU_APPS_USE_LABEL`,
`KAIJU_APPS_USE_TEXT`, `KAIJU_APPS_PROBES=1`, `KAIJU_APPS_SECRET`. k3d: `e2e/gate-apps.sh` sets them;
the gate install: `docs/gates/gate-apps-runbook.md`. A few model turns.

`app-only-answer.spec.ts` (KOBE-608) asks the model to open the app of `KAIJU_APPS_CONNECTOR`
(prompt `KAIJU_APPS_OPEN`, as for the Explorer Gate) and checks that its answer shows only the app
card(s), that "Show response" (closed, keyboard) reveals the rest, and the same after a reload.
It skips without that connector's app, unless `KAIJU_REQUIRE_APP=1`. One model run.

## Console sections (KOBE-291)

`console-sections.spec.ts` opens the Site audit log (Verify chain, a category filter and Clear),
Site backup and restore, and the Team inventory, and checks none of them is a "coming soon"
placeholder. Read-only, no tokens. `KAIJU_USER` must be a site Admin or the Owner and a team admin
of the active team: `npx playwright test console-sections`.

## Appearance (KOBE-501)

`appearance.spec.ts` brands the site on Site → Appearance and puts it back: renames it (the bar's
`h1` and `document.title` follow; the server-rendered HTML of a fresh load already has the name),
uploads a generated 1×1 PNG as logo and favicon (the header's `<img>`, `<link rel="icon">`), has
a `<script>` SVG refused with its reason, picks the Plum preset (AA in light and dark on a console
page and on the chat, `support/colours.ts`) and resets to Kaiju's defaults, also when a step fails.
The web caches the branding for 30 s, so checks poll a fresh render. `KAIJU_USER` must be the site
Owner or an Admin. No tokens: `npx playwright test appearance`. The page is in the console
screenshots too; its first `consoles` run needs `--update-snapshots` for its new baseline.

## Thinking level (KOBE-260)

`thinking.spec.ts` looks in the model picker for an enabled model that offers a thinking level
(Site → Models: a reasoning model with a thinking control and thinking allowed; the team must not
have turned it off), picks **Thinking off**, asks for one word and checks that the answer has no
reasoning block and that the thread and its run record `off`. It skips itself when no model
offers a level. On kobe-gate1, give glm-5.3 the `reasoning_effort` control first.

## Console screenshots (KOBE-294)

`consoles.spec.ts` screenshots every Site console, Team console and My-area page in light and dark
(full page, times masked) for the move of the consoles to Tailwind. It spends no tokens and changes
nothing. `KAIJU_USER` must be the site Owner and a team admin of the active team; the pages come
from the consoles' navigation, and detail pages (an agent, a skill, a project) from the first item
of their lists.

```bash
npx playwright test consoles --update-snapshots=all   # baseline, before a page's styling changes
npx playwright test consoles                          # compare later; diffs in test-results/
```

Baselines land in `console-shots/<platform>/<theme|mobile>/<page>.png` (gitignored: they show
deployment data); take and compare them on the same platform (the Playwright container, or the
Mac). Besides light and dark at 1280 px, a phone-width pass (390 px) covers the folded nav, a
table and a form. A page that fails to load is reported at the end without stopping the rest.
A page with no baseline on the machine (a fresh checkout, a container that keeps no files) is
not compared: it still has to load and keep its spacing, and its screenshot is attached to the
report. To compare in a container, copy `console-shots/` out of the baseline run and back into
the next run's `e2e/browser/`.

## What you get

- `test-results/`: per-test traces and screenshots of failures, and `results.json`.
- `playwright-report/`: the HTML report (`npx playwright show-report`).
- `.auth/user.json`: the signed-in session the `setup` project saves for the specs. It holds a
  session cookie: it is gitignored; delete it after a run on a shared machine.

## Egress access (`egress-access.spec.ts`)

KOBE-605. `KAIJU_USER` must be a site admin and admin of the active team (`KAIJU_TEAM`), `KAIJU_USER2`
an ordinary member. Hosts come from the environment: `KAIJU_EGRESS_BLOCKED_HOST` (an external host
no ceiling pattern covers; member2 requests it and the site admin approves in the Site console),
`KAIJU_EGRESS_INTERNAL_HOST` (a host on the cluster ingress, with `egressProxy.clusterIngress` on and
no ceiling pattern covering it; approved as Internal from the card) and `KAIJU_EGRESS_PRIVATE_HOST`
(resolves to a private address that is not the ingress; must stay blocked). Each scenario skips
without its variable. Clean-up removes the ceiling rows and team enablements it added.

## Thread-file map (`thread-file-map.spec.ts`)

KOBE-613 (spec `docs/specs/thread-file-map.md`). The agent reads one file of a new `kobe-613-*`
folder and writes another (two short turns with the `read` and `write` tools; with
`KAIJU_FAKE_MODEL=1` the fake's `tool:` lines). The spec waits until `GET /v1/threads/{id}/file-links`
lists both, then at 1,280 px checks the Threads panel's lines: solid to the written file, dashed to
the read one, the pin keeps them, hovering the file in the workspace rail draws a line to the
thread; at 900 px no rail and no lines, only "Files (N)". With `KAIJU_USER2`/`KAIJU_PW2` (skipped
without them) a thread in a new project (`KAIJU_USER` must be allowed to create projects) reads the
project's file, writes one in the owner's workspace and is shared with the team: member2 sees the
project file by name and the owner's file only as a count. Clean-up deletes the folders, unshares
and archives and deletes the project. `npx playwright test thread-file-map`.

## Site proposals (`site-proposals.spec.ts`, Gate C, KOBE-407)

member2 (`KAIJU_USER2`/`KAIJU_PW2`, a plain member; skipped without them) states a unique office
office fact (a meeting room's name) in a no-tools turn, runs Learn from this chat and proposes the candidate to the Site
with a justification; the owner (`KAIJU_USER`, Team admin and Site admin) confirms it with an edit
on Workspace console › Memory › To the Site, checks the Site console detail (statement, kind,
justification, source Workspace, date, none of the conversation), requests changes, confirms
again and approves. member2 then reads it as a Site memory naming no Workspace, and Your Site
proposals says Approved. Fails (not skips) when Learn is unavailable or the pass finds no
candidate. Light and dark screenshots of the detail and the To the Site tab are attached; the
Site memory is archived at the end. One short turn and one learning pass:
`npx playwright test site-proposals`.

## Single sign-on (`sso.spec.ts`, KOBE-634)

Sign-in with the mock identity provider (`e2e/sso/mock-entra.mjs`), registered as its own generic
OIDC provider (slug `e2e-mock`, issuer at the mock's in-cluster name) beside any real provider,
which the spec never touches: the **Sign in with** button on the sign-in page; a first sign-in
that creates a member from an access mapping, the **Managed by** row in the Team console and
**Take over**; linking an organization sign-in to member2's account (refused as `not_allowed`,
member2's password, the confirm page, **Link**, a second SSO sign-in, **Unlink** in Sign-in
methods); and a person provisioned by the mock's SCIM client who is signed out in the browser the
moment SCIM deactivates them. The test-only person comes from the `mock_user` parameter the spec
adds to the authorize request. No model tokens: `npx playwright test sso`.

Deploy the mock first with `e2e/sso/gate1-mock-idp.sh` (it prints the Helm values to add and the
variables below). The spec registers the provider through the API when it is missing (console
provider, needs the envelope key), turns it on for the run and off again, adds and deletes the
mapping, and creates and revokes a SCIM token. `KAIJU_USER` must be the Owner (or a site admin) and
a team admin of its active team (`KAIJU_TEAM`). Each run leaves two deactivated `sso-e2e-*`
accounts (Kaiju never deletes users).

| Variable                       | Meaning                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| `KAIJU_SSO_MOCK_ISSUER`        | The mock's issuer (`https://mock-idp.kaiju-sso-mock.svc.cluster.local/<tenant>/v2.0`).  |
| `KAIJU_SSO_MOCK_CLIENT_ID`     | Its client ID (only to register the provider).                                          |
| `KAIJU_SSO_MOCK_CLIENT_SECRET` | Its client secret (only to register the provider); from the `mock-idp-client` Secret.   |
| `KAIJU_SSO_MOCK_MAP`           | `ip:port` of the cluster's ingress: Chromium reaches the mock's name there.             |
| `KAIJU_SSO_MOCK_SLUG`, `_NAME` | Optional: slug (default `e2e-mock`) and display name (default `Mock IdP (e2e)`).        |
| `KAIJU_USER2`, `KAIJU_PW2`     | member2 for the link test (password sign-in, no authenticator app); skipped without it. |

`sign-in-sso-only` (KOBE-774) checks the sign-in page with **Require single sign-on** off and on,
using the same mock and variables: the Owner (`KAIJU_USER`/`KAIJU_PW`, no authenticator app) links
their account to the mock once, turns the setting on from that SSO session and off again. Turning
it on ends every local session, the suite's stored one included, so run it on its own:
`npx playwright test sign-in-sso-only`. If a run dies with the setting on, turn it off in the Site
console or with `kaiju sso allow-local-sign-in` (see the guide's Single sign-on page).

The spec imports the mock's SCIM client from `../sso/`, so copy `e2e/sso` beside `e2e/browser`
when you run the suite elsewhere (for example in the Playwright container:
`tar -c e2e/browser e2e/sso --exclude node_modules`, then `cd e2e/browser`).

## Git section (`git-section.spec.ts`, KOBE-761)

The Workspace admin console's Git page and the members' read-only list on My connectors.
`KAIJU_USER` must be a Workspace admin of the active team. Self-contained: the first two tests
answer `/v1/team/git/connections*` in the browser with a fake (`page.route`), so no git host is
needed and nothing is stored; they walk the three-step Connect dialog with a fake token and check
it is sent only in request bodies and never shown. The third test runs **Test** (without saving)
against a real host and is skipped unless `KAIJU_GIT_PROVIDER` (`github`, `gitea` or `forgejo`),
`KAIJU_GIT_ORG`, `KAIJU_GIT_TOKEN` and, for GitHub Enterprise Server, Gitea or Forgejo,
`KAIJU_GIT_BASE_URL` are set (pass the token from a secret store). No tokens:
`npx playwright test git-section`.

## OAuth connect (`connector-oauth.spec.ts`, KOBE-835)

Connect, the result notice and Disconnect on My connectors against a real authorization server.
Set `KAIJU_OAUTH_CONNECTOR` to an OAuth connector enabled for `KAIJU_USER`'s active workspace whose
authorization server consents without a login page (the e2e fake `e2e/lib/fake-oauth-mcp.js`,
reachable from both the browser and the cluster); without it the spec skips. No tokens:
`npx playwright test connector-oauth`.

## Connector skills (`connector-skills.spec.ts`, KOBE-1020)

A Site admin Re-probes a connector that ships two skills, reviews and approves the one that
changes, sees it in the Catalog under the **From connector** filter (Copy to Workbench opens a
draft), then the fixture changes and the next Re-probe holds the change for review while the
approved version stays. The server is `e2e/lib/fake-skills-mcp.cjs` (node only). Set
`KAIJU_SKILLS_URL` (its MCP URL as mcp-proxy reaches it) and `KAIJU_SKILLS_FIXTURE` (its base
URL as the runner reaches it, for `/_drift` and `/_reset`); `KAIJU_SKILLS_CONNECTOR` names the
connector (default `e2e-skills`, registered when missing). Without the first two it skips. No
tokens: `npx playwright test connector-skills`.

## Console homes: Needs your attention (KOBE-850)

`admin-attention.spec.ts`: `KAIJU_USER` (a Team admin and site Owner or Admin) uploads a team skill
version, sees the Workspace console home's "Skill versions to review" card count it (the same count
as the review queue) and follows Review to the queue; on the Site console home the Skill Registry
card shows the Registry queue's open count. Every card is checked against the endpoints. The spec
rejects its version at the end. No tokens: `npx playwright test admin-attention`.

## Console homes: Health and usage (KOBE-852)

`admin-summary.spec.ts`: `KAIJU_USER` (a Team admin and site Owner or Admin) has one conversation,
then sees the Workspace console home's Health and usage tiles count it (runs, conversations and
tokens in the last 24 hours; every tile with a Details link, none failed) and the Site console home
show the summed runs, the top Workspaces and a status per system health check. The server caches
the tiles for 60 s, so the spec waits up to 150 s. One model call:
`npx playwright test admin-summary`.

## Console homes: sparklines (KOBE-978)

`console-sparklines.spec.ts`: `KAIJU_USER` (a Team admin and site Owner or Admin) sees each
numeric Health and usage tile on the Workspace console home lead with its total "over 7 calendar days", the
change and a sparkline whose days show on focus (arrow keys, Escape); **30d** changes every tile,
is still chosen after a reload and on the Site console home; the spec puts **7d** back at the end.
No model call: `npx playwright test console-sparklines`.

## System health (KOBE-931)

`system-health.spec.ts`: `KAIJU_USER` (the Owner or a site Admin) opens Site console → System →
System health, sees the overall status and a status word on each of the five cards, then sets a
test-only threshold override (`PUT /v1/site/system-health/test-override`, `pg_connections` at
0.01 %, 10 minutes) that turns the Database connections row to Problem at once: the row says
Problem, the Site home's **System health problems** card links to the page, and the row's Guide
link opens the guide at `#pg-connections`. The spec clears the override at the end; it expires on
its own after 10 minutes if the run dies. Needs `systemHealth.testOverrides.enabled: true` on the
install (test installs only; without it the route is a 404 and the spec says so). No tokens:
`npx playwright test system-health`.

## Workspace deletion (`workspace-deletion.spec.ts`, KOBE-791)

`KAIJU_USER` (a Site admin; the gate1 Owner) asks to delete a throwaway Workspace in Site console ›
Teams (the dialog's summary, a reason, the slug), approves it, checks that member2 (`KAIJU_USER2`)
sees the banner with Export my data and no composer in the chat, then cancels the deletion. It
never touches an existing Workspace: it creates `e2e-deletion-probe` on its first run with
`KAIJU_USER` as its only team admin and reuses it (fixture note: `KAIJU_USER` stays a team admin
of the probe). member2 is added to the probe as a plain member for the run and removed at the end,
with their active team put back, so member2 keeps their one Workspace. The spec always leaves the
probe active with no request (cancel, or withdraw), so nothing is deleted. It does not approve when
the site's grace period is shortened below a day (a test setting): the deletion could start during
the run, so it skips and withdraws instead. The approval also needs the rule to let `KAIJU_USER`
approve their own request (the Site owner under "Site owner only", or the only Site admin under
"Two site admins"); otherwise the spec skips after the request and withdraws it. The approval
emails every Site admin and the probe's members. No model tokens:
`npx playwright test workspace-deletion.spec` (plain `workspace-deletion` also picks the full
spec below, which skips itself on a site with the full grace period).

## Full workspace deletion (`workspace-deletion-full.spec.ts`, KOBE-798)

The whole flow of spec delete-workspace §8 on a test site. `KAIJU_USER` creates a throwaway
Workspace `e2e-del-<time>` and its neighbour `e2e-del-<time>a` (the slug that sorts right after),
uses both from a second session of their own (a project with a file, a titled thread, an upload; no
model), adds member2 to both as a plain member, then asks to delete the first and approves in Site
console › Teams. Right after the approval it checks member2's banner (Export my data, no composer,
writes refused with `workspace_pending_deletion`) and the owner's read-only state, and that the
grace has not ended meanwhile. It waits for `deleted` (grace + 12 minutes): no halt, the slug
released, the tombstone's totals, the audit trail (requested, approved, started, step completed,
deleted) and no members left. The neighbour must be unchanged (state, slug, members, threads,
projects, files) and member2 still in `KAIJU_USER`'s own Workspace; nobody is deactivated. A new
Workspace then takes the old slug, and it and the neighbour are deleted too and followed to
`deleted`.

It runs only with a grace period of 2 to 5 minutes; otherwise it skips before writing anything.
Shorten it on the test database first, and put it back as the first step after the run (while it
is short, any real approval on that site gets the short grace too):

```sql
ALTER DATABASE <db> SET kaiju.workspace_deletion_grace = '3 minutes';
-- right after the run
ALTER DATABASE <db> RESET kaiju.workspace_deletion_grace;
```

It applies at once (read from the database's settings at each request and approval). The approval
rule must let `KAIJU_USER` approve their own request (as above), else it skips before creating
anything. ac-5 (a person left with no Workspace stays active and sees "You are not in any team
yet") is covered only with `KAIJU_LONE_USER` / `KAIJU_LONE_PW`: a password account in no Workspace,
which joins the deleted Workspace and signs in afterwards. Kaiju has no sign-up and invitation
links go only by email, so the operator makes that account once; it is in no Workspace again after
every run. Without it the test passes with an `ac-5-not-covered` annotation. Workspaces left behind
by a failure are named in `leftover` annotations (active ones need deleting by hand; pending or
deleting ones finish on their own unless halted). A server with `KAIJU_RETENTION_PAUSED` also
pauses the deletion job, so the wait times out. Keep `retries: 0`: a retry would make more
throwaways. No model tokens, 10-20 minutes: `npx playwright test workspace-deletion-full`.

## Icon sweep (`icon-sweep.spec.ts`, KOBE-898)

A crawl for icons and pictures that render empty, invisible or broken. It visits every page of the
member app, both consoles (their navigation, so new sections are covered), the Me pages, the docs
viewer (its Guide nav), the first detail page of each list and the signed-out pages (sign-in,
forgot and reset password, SSO link) in a fresh context, in light and dark at 1440 and
390 px, and opens the cheap popups on each: every `aria-haspopup` control in view (skipping
delete, revoke and the like), the command palette, the shortcuts sheet, the phone drawer and the
hovered last answer of the newest thread. On each it flags icon-only controls whose glyph has no
size, draws nothing, has no stroke or fill, stays transparent on hover and focus, or is under 3:1
on the control's background; drawings squeezed to nothing; `<img>`s that failed to load; and
favicons that do not answer with an image (`tests/support/icon-scan.ts`). A first test plants one
defect of each kind and expects each to be caught, so an empty report means a clean site.

Read-only, no tokens; `KAIJU_USER` must be the site Owner and a team admin. It fails on any finding
and is in no CI job (about 10 min per pass against a remote deployment):

```bash
npx playwright test icon-sweep                        # four passes, ~40 min
npx playwright test icon-sweep -g "dark at 390"       # one pass
KAIJU_SWEEP_ONLY=/,/admin/site/models npx playwright test icon-sweep   # some routes
KAIJU_SWEEP_SHOTS=1 npx playwright test icon-sweep    # also a screenshot of every state looked at
```

Findings (with a screenshot around each element) and the routes and states covered land in
`test-results/icon-sweep/` (`findings-<scheme>-<width>.json`, `coverage-*.txt`, `shots/`), outside
git: they show deployment data. A finding that is not a defect goes in the spec's `ACCEPTED` list
with its reason.

## Writing specs

- Select by role and accessible name, labels and `data-kaiju-*` attributes (`data-kaiju-steering`,
  `data-kaiju-scroll`, `data-kaiju-follow`, `data-kaiju-marker`), never by CSS class.
- Use the `chat` fixture from `tests/support/chat.ts`: `open()` starts a new conversation,
  `ask()` sends and waits for the run to finish, and every thread it saw goes to Trash afterwards.
- Keep prompts short and tool-free; allow generous timeouts for runs (`RUN_TIMEOUT_MS`).
- Compaction needs a short turn **before** a turn over Pi's 20k-token "keep recent" budget;
  otherwise the server answers `nothing_to_compact` (see `compact-now.spec.ts`).
