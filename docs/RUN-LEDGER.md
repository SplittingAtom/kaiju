# Run ledger

Working state for agents building Kobe. Update before clearing context; read on resume (then run
Hadron ignite and re-read the current ticket).

## Current

Index only: the coordinator edits this file; each ticket keeps notes in `docs/ledger/KOBE-<N>.md`.
Parallel-work rules: [parallel-work.md](parallel-work.md); handoff: [agent-prompt.md](agent-prompt.md);
Hadron via `scripts/hadron.sh`.

- **Gate 2026-12-31, waiting for Chris:** KOBE-1052, 1076..1078, 1083, 1084, 1088, 1090 and
  1178..1180 merged; gate1 on `local-4feba68b6e1f`. Evidence: `docs/gates/2026-12-31.md`. Next, in
  this order (Chris): KOBE-1181, 1182, 1177, 1164, 1183. KOBE-1158..1161 (event triggers) on hold.
  New in the backlog: KOBE-1184 (gateway time per call).
- **ask_user shipped (2026-12-30):** agents can ask the member questions as an answer card
  (spec `docs/specs/ask-user.md`, AU-1..16 decided by Chris): KOBE-1168..1172 merged (#1139, #1141,
  #1142, #1143, #1145), switched on by #1144 (also raised the hello frame's capability cap 32 -> 64:
  a real sandbox announces 33 with ask_user, and the server had refused every hello). Also since
  the gate: KOBE-1154 (#1135), 1156 (#1133), 1157 (#1131), 1162 (#1132), 1163 Pi 1.12 (#1134),
  1165 (#1136), 1166 policy guard (#1137), 1174 (#1140), 1175 (#1146), 1176 (#1147). gate1 on
  `local-3c9c9815ec10`: 43 browser specs passed, 4 skipped, incl. agent-questions (live ask).
  Backlog left: AU-F KOBE-1173 (parked, AU-16), send p95 ~405 ms (wake step), KOBE-1158..1161
  and 1164 (not started), KOBE-769 (Git hosts), pillow (no patched release), the 1000-cap paging
  (Pi), the load-test Workspaces and dumps (Chris decides).
- **Final gate approved (2026-12-29):** KOBE-1079 done. Waves 0–8 plus the gate backlog wave
  (KOBE-1142..1148, 1152, 1153, 1155) merged; gate1 on `local-ca2b2768ffd3` (main `ca2b2768f`).
  Evidence: `docs/gates/2026-12-27-final.md`. Backlog left: KOBE-769 (Git hosts), 1154 (send p95),
  1156 (shutdown sweep uses closed pools), Pi 1.12 evaluation, connector listing past the 1000 cap,
  node disk at 82 %, the load-test dumps (Chris decides), old image tag `local-22f3c192216e` (still
  used by pods).

- **Pipeline B (2026-11-10, one PR, one CI run):** KOBE-601 (Responses keep a valid
  `reasoning.summary`), KOBE-600 (Bifrost v2.5.1 by digest; back up the Bifrost PVC before
  upgrading: its store migration is one-way), KOBE-606 (built-in web search removed, migration
  0204; web search comes through MCP connectors, Chris 2026-11-10), KOBE-605 follow-up (answers
  keep their blocked cards after the run and on reload; `GET /v1/threads/{id}/egress-blocked`),
  KOBE-573 (roster docs, `docs/agents.md`), KOBE-599 (Files panel: Refresh syncs first, the panel
  lists again by itself). KOBE-561 closed as superseded by KOBE-562. Then one gate1 deploy and the
  egress-access and files-refresh specs.
- **Egress access lane (2026-11-10):** KOBE-602..604, 552, 563 merged (#517, main `5f629f30`);
  gate1 upgraded to `local-5f629f30c372` with `egressProxy.clusterIngress` on and the internal apps'
  wildcard internal and enabled for Team1 (a site admin's choice, value in the local notes). The
  egress spec's first gate1 run found blocked cards vanishing after a run (fixed in pipeline B);
  KOBE-605 closes after the rerun; KOBE-563 waits for five green executor runs. KOBE-607 (first
  tool run after a wake can hang) filed.
- **Projects in conversations at its gate (2026-11-10):** KOBE-587..593 and KOBE-586 merged in
  three waves (#510, #511, #512); gate1 upgraded to `local-4436e1af08aa` (backup
  `pre-projects-lane-2026-11-10.dump` kept, dry-run listed 2 archived restricted projects); the
  three browser specs pass; gate doc `docs/gates/gate-projects-in-conversations.md`; waiting for
  Chris at KOBE-594.
- **Projects in conversations lane started (2026-11-09):** spec
  `docs/specs/projects-in-conversations.md` (Chris's decisions §11), brief
  `docs/ledger/projects-lane.md`; KOBE-587 (PC-0, remove restricted) first, then KOBE-586 and
  KOBE-588..590 (web), KOBE-591 → 592 (proposals), KOBE-593 last; gate KOBE-594.
  KOBE-593 notes: `docs/ledger/KOBE-593.md`.
- **Workspaces gate approved by Chris (2026-11-09):** KOBE-583 done; gate1 on `local-3a893e08156a`.
- **Workspaces lane at the gate (2026-11-09):** KOBE-576..582 merged (PRs #494 #496 #498 #499
  #500 #501 #502, fixes #504 #505); kobe-gate1 reinstalled fresh (backup
  `pre-workspaces-2026-11-09.dump` kept) and upgraded to main; `workspaces.spec.ts` passed; every
  GV4 audit event on gate1; backup/restore round trip identical; `license:gate` 0 pending. Gate doc
  `docs/gates/gate-workspaces.md`; **waiting for Chris at KOBE-583**. The KOBE-577 squash had
  silently reverted KOBE-571 (#495); restored by #504 (see Open problems).
- **Workspaces lane started (2026-11-08):** Chris's kickoff (pasted prompt in
  `docs/ledger/workspaces-lane.md`): work KOBE-576..582 to completion and stop only at the gate
  KOBE-583. Spec `docs/specs/workspaces.md` (Hadron b1e23088; decisions in §14 final): Workspace =
  the team row, Team = people, Scratchspace = the member's volume, Projects with visibility
  workspace|restricted, roles owner/editor/reader, builder → contributor, Kobe-native versioned
  commits (checkout, commit, update, discard, history, revert; agent commits via policy + signed
  approval, refused in auto/scheduled runs), mount-on-conversation, Files panel tree, object budgets,
  history retention. Order 576 → 577 (the lane's only migrations) → 578→579 ∥ 580→581 → 582, then a
  fresh kobe-gate1 install (MG0, Chris approved the purge; pg_dump kept) and
  `docs/gates/gate-workspaces.md`. Earlier small lane KOBE-585 (Add to project, PR #488) is
  reconciled inside WS-3/WS-4 (notes in the lane brief).
- **Agents roster lane filed (2026-11-08):** Chris's ask: "My Agents" becomes **Agents** with
  Personal, Team and Site rosters; forks and new agents land in Personal and are assigned to a team
  or the site. Spec `docs/specs/agents-roster.md` (PR #475; Hadron spec 4a057ebf): rosters are
  references with a version rule, builders assign directly, team-owned agents stay, forks of team
  content are bound to their team, proposals, transfer/adopt, per-roster suspension, schedules pause.
  Tickets KOBE-565..573 (lane brief `docs/ledger/agents-roster-lane.md`); lane started 2026-11-08 on
  Chris's "start the agents roster lane": KOBE-565 (DB) first, alone.
- **Create kobe.skill.yaml at promotion (2026-11-07, Chris's ask; KOBE-564,
  `docs/ledger/KOBE-564.md`):** the Promote panel's `no_manifest` refusal gains "Create
  kobe.skill.yaml": the member picks a team-enabled model (team default preselected) and a license,
  Kobe drafts the manifest in one run-less server call (new purpose `skill_manifest`: token without
  thread/run, gateway skips the run check, `run_usage` row with `run_id` NULL, custom migration 0192) and forks the version into a Workbench draft with the file (`POST
/v1/skills/promotions/manifest`; also `POST /v1/skills/drafts/:id/manifest`). The reply is
  cleaned to the package contract; name, version and license are never the model's. The Workbench
  editor offers the same under its file tree. Deployed to kobe-gate1 as `local-40f2d51a1609` (Helm
  rev 115; rollback `local-cab5871aa7db`; `local-2777b6872b1a` pruned), reconcile failed:0; the
  `skill-manifest` spec passed both flows against the live model (glm-5.3-flash). Decisions in the
  ticket ledger; docs in skill-package.md and design/server-model-calls.md.
- **Catalyst look lane (2026-11-06/07, Chris's asks during the run):** KOBE-550 (PR #460, main
  a2a89e27): the Catalyst query tool's look in Kobe — a brand-coloured hover glow on every card-like
  surface in every theme (`kobe-panel`, glow tokens, docs/theming.md §7), a seventh preset
  `catalyst` (light + Rehoboam dark, glow shadows, dark ambient), the Used-skill chip's gold icon,
  click-to-rename on the thread name (no pencil), the lineage strip as one inverted sharp chip (spec
  TL3 amended), no "App from" header on MCP app frames (T9 amended). Deployed to kobe-gate1 as
  `local-a2a89e27b34c` (rollback `local-cbaf76e1559a`; `local-688f4360c7f5` pruned), reconcile
  failed:0; composer glow and the Catalyst preview checked in Chromium; `thread-lineage` and `fork`
  specs passed on gate1 (6 passed). KOBE-551 (PR #461, main 02c12b56): a Lakehouse Picker item
  dropped on the composer (`application/x-catalyst-lakehouse+json`, validated, never trusted) adds
  exactly what a picker click adds (the chip and its reference; no text since KOBE-490 — decided
  for parity, recorded in the ticket ledger); a Firefox Playwright project behind
  `KOBE_ALL_BROWSERS=1`. Deployed as `local-02c12b56b386` (rollback `local-a2a89e27b34c`); the
  `lakehouse-drop` spec passed on gate1 in Chromium and Firefox (synthesized drag). Follow-ups the
  same day: KOBE-553 (PR #463, main 2777b687; Firefox spec fix #466) — Chromium refuses native drags
  out of a sandboxed app frame (crbug 59081; Firefox allows them), so the picker drag is pointer-driven
  and told to the host over the bridge (`kobe/notifications/drag-start|move|end|cancel`, validated and
  rate-limited; the host draws the ghost and the cue and inserts through the KOBE-551 chain; spec §8),
  with Catalyst's CAT-247 picker build (mcp `0d6e9345`, rollback `9bd7a0d1`; template `a22b2cf5…`
  approved on gate1 19:53Z). The `frame-drag` spec (a real `page.mouse` drag) passed on gate1 against
  the live picker in Chromium and Firefox. Chris's decisions on the open points: KOBE-555 (PR #464)
  ships Outfit + JetBrains Mono for the `catalyst` preset, OFL-1.1 allowed and both fonts inventoried
  (TH10 amended); KOBE-554 (PR #467) floating shell columns as cards with gaps (docs/theming.md §9);
  gate1 switched to the Catalyst preset by Chris. KOBE-558/559/560 (PR #465): icon actions without the
  browser's default border, the rail's Apps tab shows only the picker (MA3 amended; apps launch from
  the + menu), no line under the top bar. Deployed together as `local-cab5871aa7db` (rollback
  `local-2777b6872b1a`); gate1 specs: `thread-lineage`, `fork`, `lakehouse-drop`, `frame-drag` (live picker), `app-placement`, `app-item-chips`, `rail-header`, `rail-resize` passed in Chromium, `frame-drag` and `lakehouse-drop` in Firefox; a style probe confirmed no icon borders, no bar line, card columns with 16 px gaps and Outfit in the composer. Then KOBE-557 (PRs #469 migration and #471, main 136de5cf): the
  gateway's usage meter splits reasoning tokens out of output (the provider's non-zero split, else
  an estimate from the streamed thinking text, chars/4, flagged `reasoning_estimated`; Anthropic has
  no split), `run_usage.reasoning_tokens`, per-run usage API fields, and `thinkingBudget(control,
level)` in protocol (`THINKING_EFFORT_BUDGETS` off 0 / low 2000 / medium 8000 / high 24000;
  docs/design/thinking-controls.md). KOBE-556 (PR #470, main f56dd50b): the thinking level is
  assistant-ui's Reasoning effort pills (vendored, MIT, inventoried) under the composer, the default
  pill stores null (a member cannot pin the team default explicitly — trade-off in the ticket
  ledger), and a "spent / budget" bar under the pills shows the latest run's reasoning against the
  budget of the level it ran with. Deployed as `local-f56dd50b116a` (rollback `local-40f2d51a1609`,
  Chris's KOBE-564 build; `local-cab5871aa7db` pruned); `thinking` spec passed on gate1 and a
  one-off check showed "about 19 of 8k thinking tokens (estimated)" after a Medium run. KOBE-562 (PR #479, main
  0f2efcea; supersedes KOBE-561): "Logo takes the theme colour" (`branding.logo_theme_color`,
  default off) serves an inline-safe variant of an SVG logo (rebuilt from the §2.1 reader's parse
  through an element/attribute allowlist, paints to `currentColor`, ids prefixed, nested `svg`
  dropped; by its own hash at `…/assets/logo?inline=1`) that the web inlines after a second check,
  and an SVG favicon in `currentColor` with its own light/dark style; raster logos and the `<img>`
  path unchanged; the dark logo is not used while the setting is on. Deployed as
  `local-0f2efcea3bbe` (rollback `local-f56dd50b116a`; `local-40f2d51a1609` pruned), reconcile
  failed:0, branding unchanged (setting off). Open: the ac-6 light/dark check once Chris turns the
  setting on with his logo, and the 820–871 px artifact column question in the KOBE-554 ledger. CI note: the `publish` workflow fails on
  main since 2026-11-07 on Trivy CVE-2026-109869 (undici) in the sandbox image; the Files-rail
  delete-cancel unit test flaked once in the merge queue (fixed here: wait for the dialog); the
  executor shard's idle-sandbox hibernation checks fail on slow hosted runners (KOBE-563, two queue
  drops, shard limit raised to 60 min); the KOBE-480 Bifrost pricing-outage exemption matched only one
  wording of the upstream failure and dropped PR #469 when the datasheet download answered 503 and a
  truncated body (pattern widened to any datasheet load failure from its URL); the sync-conflict
  "note frame" DB test read the pending note before the handler marked it told (PR #473, polls);
  two follow-ups DB tests (KOBE-222) crossed requests because the epilogue task starts two round
  trips after the completion commit, so `settled()` returned early (PR #476, calls scoped by run
  and awaited).
- **Conversation tree lane (2026-11-06, spec by Chris's decisions of 2026-11-05):**
  `docs/specs/conversation-tree.md` (Hadron spec e8b1281a; docs PR #446). Shipped in per-ticket PRs:
  KOBE-541 spike (#447: a Pi 1.4 extension summarises a branch through `navigateTree`, and
  `session.restore` keeps inactive branches, so KOBE-548 was built), KOBE-542 protocol shapes (#448;
  `thread.updated` gains optional `leaf_entry_id`, its title becomes optional), KOBE-543 server (#450:
  `thread_branch_labels` with RLS and probe fixtures (migrations 0188/0189), the `branches` read, the
  label write, the hover card's junction count, `thread_busy` on queued runs and the leaf rate limit,
  `thread.updated {leaf_entry_id}` on run-made leaf moves, every branch in export), KOBE-544 the local
  head (#449: browse any branch without moving the leaf, the bar with Make it current, a reader's
  picker never calls the leaf route, search hits open on their branch), KOBE-545 tree projection, lane
  layout, badges and `--kobe-lane-1..8` in six presets (#452; #451 adds `forked_at_entry_id` to lineage
  fork rows), KOBE-546 the Conversation tree panel at `/tree`, Continue from here, labels UI, the
  narrow list (#453), KOBE-547 Compare versions (#454), KOBE-548 Make it current and carry a summary:
  run kind `branch_summary`, migration 0190, the extension command armed by the sandbox agent, audited
  `thread.branch_summarized` (#455). Reviews: Opus security + DB passes on 543 and 548, code-review
  medium on the web tickets; all findings fixed or recorded in the ticket ledgers. Deployed to
  kobe-gate1 as `local-cbaf76e1559a` (Helm rev 110; rollback `local-688f4360c7f5`; `local-f5a5575c1486`
  pruned), reconcile failed:0. KOBE-549 browser specs (`conversation-tree`, `conversation-tree-views`)
  passed on gate1 as owner and second member: 10 passed in 2.7 min (branch from an answer, browse and
  Make it current, reader browsing, labels, phone-width list, search hit on another branch, Compare,
  export `branches/`, carry a summary). Lane done.
- **Thread lineage and folders lane (2026-11-01, spec by Chris's decisions of 2026-10-31):**
  `docs/specs/thread-lineage-and-folders.md` (Hadron spec 71dcf77b). Shipped in six PRs: KOBE-532
  protocol shapes (#436), KOBE-533 `GET /v1/threads/{id}/lineage` (#437), KOBE-534 the
  `thread_folders` table and `threads.folder_id` (#439) then the folder routes, filing by owner or
  reader, `?folder=` lists and counts, export path and audit events (#440), KOBE-535 the lineage strip
  in place of the "Forked from" note (#438; the fork specs followed it), KOBE-536 the two-rail Threads
  panel (#442; the organize spec follows the Archived node). Deployed to kobe-gate1 as
  `local-f5a5575c1486` (Helm rev 108; rollback `local-114565d7ceb5`; `local-2e086c5496b2` pruned),
  reconcile failed:0. KOBE-537 browser specs on gate1: `thread-lineage` passed; `thread-folders`
  passed for the second member and failed for the owner at Delete: with Current chosen, the threads
  the server took back stayed off screen until the next list read (the web client only refreshed the
  folder store). Fixed in the KOBE-537 PR (`session.removeFolder` re-reads the list and tells other
  tabs; unit test first), PR #444 (one queue rerun: gate4's U1 invite call failed on the runner's
  network). Deployed as `local-688f4360c7f5` (Helm rev 109; rollback `local-f5a5575c1486`;
  `local-114565d7ceb5` pruned), reconcile failed:0; both specs then passed on gate1 (owner and second
  member folder tests, three-generation lineage: 4 passed in 1.0 min). Lane done. KOBE-538
  (Chris, same day: the team name in the upper left did nothing — the list was clipped by the slot's
  `overflow: hidden` from the KOBE-419 review fix): the switcher is a portalled popover, PR #441, its
  spec passed on gate1. The merge queue tripped three times on the e2e suite's Bifrost restart check
  during one upstream pricing outage; PR #443 lets it tolerate any number of such exits. Follow-ups
  not filed: the row submenu's "New folder…" uses `window.prompt`; the Current count is limited to the
  pages read. Filed: KOBE-539 (sandbox image libbrotli1 CVE-2026-111497 fails `publish` on main).
- **App placement lane (2026-10-31, Chris: a site admin decides where an MCP app opens):** KOBE-531 filed
  and merged as PR #431 (main 114565d7). Per pinned template, `connector_ui_resources.placement` is `chat`
  (the card, default), `artifacts` (the card is the "Opened in the side column" stub and the app opens in the
  artifact column by itself, live and on reopen, newest 3 placed cards) or `rail` (the Pickers section; the
  KOBE-460 "Picker" name rule is gone, picker-named templates were migrated). Set in the site console's
  template review (`PUT /v1/site/connectors/:id/templates/placement`, audited
  `mcp.connector.template_placement_set`); admin-fixed: `ui/request-display-mode` never moves a frame. Spec
  MA3 amended. Deployed to kobe-gate1 as `local-114565d7ceb5` (rollback `local-2e086c5496b2`;
  `local-b06345530688` pruned), reconcile failed:0; gate1 rows read Lakehouse Picker and Workspace Picker
  `rail`, the rest `chat`; `e2e/browser/tests/app-placement.spec.ts` passed against gate1 (Lake Query set to
  `artifacts`, rail launch opened the artifact tab, card showed the stub, placement reset). One merge-queue
  rerun: the e2e suite's Bifrost restart check saw two exits from one upstream pricing outage (HTTP 503);
  PR #432 lets the check tolerate up to three such exits.
- **Hardening lane 4 deployed (2026-10-30):** PR #428 merged (main 2e086c54; one CI rerun: the gate4 U7 scan's
  `sk-…` shape matched a substring of a Kobe session token, fixed in #429 with a boundary and `grep -P`).
  Deployed to kobe-gate1 as `local-2e086c5496b2` (rollback `local-b06345530688`; `local-533a9dfbc944` pruned),
  all deployments on the tag, reconcile failed:0, one expected warning (SMTP security none). Baseline filled from
  gate1: app calls are 0.98 upstream on the proxy and ~130 ms Kobe at p95 (527), probes 0.98 upstream with 26 ms
  Kobe (528), writes 55–75 % object store with Kobe ≤ 100 ms p95 (529), a fresh web pod's first page is 899 ms
  server time of which 467 ms the first branding fetch, then 13–20 ms (530). Verdicts: app calls, probe and
  connector calls leave the 300 ms route budget with their Kobe side held to it; write routes get the proposed
  Kobe-side 300 / whole-request 600 ms budget pending Chris. Open for Chris: the owner's runs in Team1 get no
  Catalyst tools (`enabled_tools: []`), so connector `tools/call` has no post-deploy sample; probe cadence 6/h
  from two replicas is a follow-up candidate.
- **Hardening lane 4 (2026-10-30, Chris: "work all the hardening tickets and add tests for each; deploy to
  production when done"):** group branch `group-hardening-4` (worktree `../Kobe-g-hardening-4`), one PR;
  the five hardening-labelled backlog tickets, three of them in parallel per-ticket worktrees merged into
  the group branch. KOBE-520 (63450b5b): premise false, the MCP proxy never held the approval key (the
  server signs and verifies on the policy re-check); tests pin it, no signing change. KOBE-529 (681fbcda):
  `workspace.*` child spans split S3 from Postgres in the three write routes, query 7/7b, write-route budget
  proposal for Chris. KOBE-527/528 (09c5a07b): `app_call.*` spans on the server, `mcp.upstream` client span
  on the proxy, queries 8/9/9b/9c (renumbered at the merge); probe cadence on gate1 is 6/h because both
  server replicas refresh every connector hourly (left as a follow-up candidate). KOBE-530: see its ledger.
  The ac-2 numbers of 527/528/529 come from ClickHouse after the deploy and are filled into
  docs/perf-baseline-2026-10-30.md. "Production" = kobe-gate1, the only install.
- **Hardening lane 3 deployed (2026-10-30):** PR #425 merged (main b0634553; CI needed two fixture fixes
  for the Pi 1.0 cut, the gate1 e2e shard's scripted agent said 1.0.0 too, and one flaky db-server rerun).
  Deployed to kobe-gate1 as `local-b06345530688` (rollback `local-533a9dfbc944`; `local-a188832871f4`
  pruned), Helm rev 105: gateway and server rolled together, no token refusals, team reconcile failed:0,
  Secret carries `trace-span`; live owner run with a bash tool call completed. Browser specs
  `file-tab-outside-change` (incl. KOBE-516's agent `mv`) pass on gate1 once they open the row by path
  (#426: the owner's workspace root has its own notes.md). KOBE-525 baseline measured
  (docs/perf-baseline-2026-10-30.md: 315 page loads over 81 routes, ClickHouse queries 1–6; attributes
  live in `metadata_names`/`metadata_values`, fixed in the queries) and follow-ups KOBE-527..530 filed.
  compute2 disk hit 86% after the build (kubelet GC threshold): docker build cache (44 GB) pruned → 44%,
  so the next image build is a full rebuild.
- **Hardening lane 3 + gate1 deploy (2026-10-30):** group 2 merged (#408 → main 533a9dfb; the gate2/gate4
  secret scan had to skip the session keys' public halves and PEM armour lines). main 533a9dfb deployed to
  kobe-gate1 as `local-533a9dfbc944` (rollback tag `local-a188832871f4`; `local-87398452b50d` and the orphan
  sandbox tag removed): PDBs on server and model-gateway, both spread over two nodes; Secret holds
  `<aud>.key/.pub`, ConfigMap `kobe-sandbox-session-verify-keys` has the four public keys; warm pools
  recycled onto the Pi 1.4.0 sandbox image; a live owner run in Team1 (bash tool call via the gateway)
  completed with no token refusals and no 1.0.x hello warning. Note: the generated Secret still carries the
  old per-audience HMAC entries (unused). Lane 3 on `group-hardening-3` (Chris: one at a time, then deploy
  for the next gate review): KOBE-522 → 521 → 519 → 518 → 516 → 525 (perf baseline, filed 2026-10-30).
  Also filed: KOBE-526 multi-client readiness (future; no API gateway, Chris 2026-10-30).
  Lane 3 done (all six on `group-hardening-3`, one PR): 522 sandbox agent re-trades its grant on a wire
  401/4001, rate-limited (Opus review: detection is wire-only); 521 run and server-call tokens signed with the
  server's Ed25519 `model-gateway` pair, the gateway holds public keys plus the pseudonymising trace-span key
  only (upgrade: gateway and server roll together; Secrets restored from pre-521 backups need a `trace-span`
  entry); 519 undici 8.12.2 override in the sandbox Pi install; 518 Pi 1.0.x hellos refused
  (`PI_PREVIOUS_MINORS` empty; the fake sandboxes greet with the pinned version now, 15 DB suites had said
  1.0.0); 516 `workspace_files.moved_to` (migration 0183), the agent's `mv` paired inside one sandbox commit,
  open tabs follow a move from the change stream for every mover and the KOBE-506 client tracking is gone;
  525 latency spans (run first token / Pi ready / tool round trip, sandbox wake/claim/hello, gateway and
  egress `http.route`), `POST /v1/telemetry/web-vitals` fed by Next's `useReportWebVitals`, an on-demand
  Playwright measurement run (`e2e/browser` `perf:measure`) and `docs/perf-baseline-2026-10-30.md` whose
  gate1 tables are filled after the deploy (`docs/perf/latency-queries.sql`; query 0 checks the ClickHouse
  column names first).
- **Hardening lane 2 (2026-10-29):** `group-hardening-2`: KOBE-511 Pi 1.0.0 → 1.4.0 (extension-API pin test;
  server admits 1.0.x with a warning until KOBE-518; undici → KOBE-519) and KOBE-513 Ed25519 session tokens
  (per-audience key pairs, public keys in a ConfigMap, kid + rotation window; server reads its bundle from
  the Secret; upgrade with no runs active until KOBE-522 lets the sandbox agent re-trade on a 401). Opus
  security reviews on both. KOBE-520 withdrawn (the MCP proxy never held an approval key); KOBE-521 filed.
- **Hardening lane 1 (2026-10-29):** Chris's spare-lane request after the low-priority review. On
  `group-hardening-1` (one worktree, agents sequential or path-disjoint): KOBE-506 file-viewer move race
  (real bug; agent/other-device moves → KOBE-516), KOBE-507 db-core 57P01 (drop waits for sessions; pool
  error logger), KOBE-510 chart eslint, KOBE-512 Trivy gate on service images, KOBE-515 PDB + spread,
  KOBE-517 next 16.4.3 (two RCEs), KOBE-514 slim images (server 1.2 GB → 580 MB). Reviews: Opus on 507 and
  514, code-review medium on 506, coordinator on 510/512/515/517. Next in the lane: KOBE-511 Pi upgrade,
  KOBE-513 Ed25519 tokens (own group, Opus security reviews).
- **Theming deployed for the gate (2026-10-29):** main 5cd8a91e → kobe-gate1 `local-5cd8a91ea59b`, then
  87398452 → `local-87398452b50d` (#403: default sans token back to Tailwind's stack after the console
  screenshots showed a font change in the Linux container). Follow-ups: #404 (Appearance e2e exact
  labels), #405 (server branding read fresh per request: the per-replica 10 s cache served stale values
  after a save). Gate ticket KOBE-508; evidence in docs/gates/gate-theming.md. Rollback tag on the nodes:
  `local-5cd8a91ea59b`. Deploy script: coordinator scratchpad `deploy-gate1.sh` (bash, from the GSD VM).
- **Theming wave 3 (2026-10-29):** KOBE-501 (Appearance page, ../Kobe-wt501) ∥ KOBE-503 (chart-seeded
  defaults, ../Kobe-wt503), then KOBE-502 (docs, ../Kobe-wt502) on Opus, reviewed (code-review medium on
  501: 8 fixed incl. the `POST /api/branding/refresh` route; Opus pass on 503: reset re-seeds in one
  transaction), folded into `group-theming-3`. Flaky tests seen: file-viewer rename (KOBE-506), executor
  e2e shard once. Next: deploy to kobe-gate1 for the gate review; 504/505 optional.
- **Theming wave 2 (2026-10-29):** KOBE-499 (branding API, ../Kobe-wt499) ∥ KOBE-500 (themed first
  paint, ../Kobe-wt500) on Opus, reviewed (Opus security pass on 499: 2 MEDIUM + 3 LOW fixed;
  code-review medium on 500: 7 fixed), folded into `group-theming-2`. Decisions: per-scheme derived
  accent; SVG allows `url(#id)` and only the SVG/xlink namespaces; `branding.show_name` key;
  web `KOBE_SERVER_URL` defaults to the server Service (port 80). Next: 501, then 502 ∥ 503.
- **Theming wave 1 (2026-10-29):** plan docs/specs/theming.md + docs/theming.md (PR #399 merged 2026-10-29, decisions
  TH1–TH12 by Chris 2026-10-28); tickets KOBE-497..505. KOBE-497 (schema+contract,
  ../Kobe-wt497) ∥ KOBE-498 (tokenize UI, ../Kobe-wt498) done on Opus, reviewed (Opus DB pass, code-review medium), folded into
  `group-theming-1`, one PR. Next: 499 ∥ 500, then 501, then 502 ∥ 503.
- **Run (2026-10-11):** one agent session at a time, sequentially (ticket agent, then its review);
  ticket agents on Opus 5.5 from KOBE-180 on. Waves A–E are done.
- **Wave E, done (2026-10-11):** Personal Schedules — KOBE-178 (#226), 180 (#235), 179 (#236),
  181 (#237), on top of 172–177. Next: deploy `main` 7c79940 to kobe-gate1 for performance testing.
- **Open after wave E:** KOBE-193, 229 (claimed, not started); gates G3a/G4a/G4b (KOBE-231..233 →
  KOBE-3/4); v1.1 Conversational Enhancements (KOBE-197..227, 234, none started); parents
  KOBE-53..65 need closing against their children. Follow-ups: KOBE-74, 95, 182, 240, 247, 252, 253.
- **Decisions (2026-10-04):** resolver's user-connected connectors are empty until KOBE-61;
  KOBE-89 shipped the Document Drafter without artifact output; KOBE-131 added its Markdown preview artifact.
- **Follow-ups filed:** KOBE-95 (budget reservations across gateway replicas), KOBE-96 (flaky
  chart `models.test.ts`). Accepted LOWs on KOBE-39: echoing upstreams can reveal injected headers
  (documented); egress token visible in `env` output.

## Done

- 2026-10-01: repo `SplittingAtom/kobe` created (private).
- 2026-10-01: Chris's k3s cluster prepared — gVisor on all 4 nodes (RuntimeClass `gvisor`, handler
  `runsc`), agent-sandbox v1.0.4 (API `v1beta1`). Details in Hadron memory.
- KOBE-5: pnpm 12 + turborepo monorepo; TS 6 strict, ESLint 10 flat config, Prettier, Vitest 5;
  Apache-2.0 LICENSE + NOTICE; README quickstart; multi-stage non-root (uid 1000) Dockerfiles for web,
  server, sandbox-agent, mcp-proxy, egress-proxy; license policy check; unit CI workflow.
  Code review: 1 HIGH + 6 MEDIUM fixed. CI green (run 36951986926). Completed in Hadron → in_review.

- KOBE-8: packages/db — withTeam, FORCE RLS on team tables with canonical NULLIF policy, tenancy
  registry + grants matrix, kobe-migrate runner, strict RLS catalog check + cross-team probe suite
  in a CI Postgres 17 job (28 tests). DB review: 1 CRITICAL + 4 HIGH fixed. CI run 36953369115.

- KOBE-6 (PR #3, merged, done): chart + isolation (Helm lookup, hook Job, server/scheduler
  initContainer), CNPG/external Postgres, NetworkPolicies, scripts. Security review: 2 HIGH fixed.
- Decision (Chris): no bundled S3 (MinIO archived/AGPL); external S3 only.

- KOBE-68: migration Job (pre-install/pre-upgrade hook; CNPG first install = ordinary Job), pods
  wait on drizzle.kobe_grants_applied; review: 1 HIGH fixed.
- KOBE-21: sandbox image (digest-pinned, Pi lockfile, hashed pip lock, setuid stripped), license
  audit, Trivy gate; review: 7 MEDIUM fixed.
- KOBE-12 (PR #8, merged): Better Auth accounts, passkeys, TOTP, first-run Owner; security review
  fixes in 68d5997.
- Parallel setup (PR pending): tenancy registry split per spec area, `db:rebase` migration script,
  union merge on barrels, per-ticket ledgers, `KOBE_DEV_NAMESPACE`/`KOBE_DEV_WEB_PORT` for Tilt.
- KOBE-7: Tilt dev loop (kobe-dev namespace, context-pinned), e2e/run.sh (20 checks incl. agent-sandbox
  Sandbox under gVisor), e2e/publish workflows; review: 4 HIGH fixed.

## Next

1. KOBE-68 → KOBE-7 (CI e2e on k3d, ghcr publish) → KOBE-21 → KOBE-12 → KOBE-14 → KOBE-29 → KOBE-69.
2. Install on Chris's k3s needs images on ghcr (KOBE-7) and a `read:packages` pull secret.

## Open problems / decisions

- **Squash trap (2026-11-09):** `git reset --soft origin/main` on a branch that has not merged the
  latest main makes a squash commit that reverts every PR merged since the branch point. The
  KOBE-577 squash (89c5195f, #496) reverted KOBE-571 (#495) with CI green; restored by #504. Merge
  origin/main first (or use a merge commit) and check `git diff origin/main...HEAD --stat`.
- **Remembered approval vs. other active runs (2026-11-09, open):** the sandbox policy check allows
  by a thread rule while the MCP proxy (review S1) requires a signed approval because another run of
  the member is active, so the call is denied with no card (Foundry `create_runtime` on gate1). Fix:
  the policy check mirrors the proxy and asks. Ticket to file.
- Dev loop and CI use k3d (k3s in Docker), Tilt drives the dev loop (superseded the 2026-10-01 note, Chris 2026-12-27).
- No local Docker engine on the dev Mac: build images with
  `DOCKER_HOST` pointing at the remote Docker host (see `CLAUDE.local.md`).
- TypeScript pinned to 6.0 because typescript-eslint does not yet support TS 7.
- License exception: `caniuse-lite` (CC-BY-4.0, data) — **needs Chris's sign-off**. `sharp` excluded
  (LGPL libvips).
- Deferred from review: pin base images by digest (do with Renovate/Dependabot, before images ship).
- Branching: tickets build on stacked branches until PR #1 merges to main (PR #2 → retarget to
  main after #1 merges).
- Dev Postgres: a test-only container on the remote Docker host (URL in `CLAUDE.local.md`).
- Ask Chris: make CI `checks`, `db`, `images` required status checks on `main`.
- Tools: helm/kubectl/k3d binaries live in the session scratchpad `bin/` (not installed globally);
  CI installs helm via azure/setup-helm. k3d test cluster `kobe` runs on the remote Docker host;
  CI runs on self-hosted runners (`ci/runners/`).
- Pending Chris sign-off: license exceptions caniuse-lite (CC-BY-4.0) and argparse (Python-2.0).
- Conversation tree (2026-11-06): no thread-level stream exists, so a leaf move by `POST /leaf`
  reaches this browser's other tabs over the per-team BroadcastChannel and other devices only on
  the focus re-read; only run-made moves ride a run stream (CT13 read that way; a thread stream is a
  possible follow-up). Eval threads answer the guard's `skill_eval_thread`, not CT9's `test_thread`.
  A branch summary that lands after Stop answers 200 (Pi's session is on it) and can leave two audit
  rows on interrupt or timeout, as compaction does. The server accepts a summary target on the leaf's
  own path (a rewind with summary); the web does not offer it. Tree rows are one line (not wrapped)
  so the SVG lines up; a search hit beyond the loaded entry pages does nothing;
  `thread-controller.ts` is over the 800-line guideline.
